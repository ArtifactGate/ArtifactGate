import crypto, { hkdfSync } from 'node:crypto';
import type { Transaction } from 'kysely';
import QRCode from 'qrcode';
import { decryptSecret, encryptSecret } from '@/crypto';
import type { DB } from '@/db/types';
import { recordAudit } from '@/domain/audit';
import { count } from '@/ops/telemetry';
import { SYSTEM, type Actor, type Ctx } from '@/domain/ctx';
import { Conflict, Forbidden, InvalidInput, NotFound } from '@/domain/errors';
import { requireInstanceAdmin } from '@/domain/users';
import { sendMail } from './mailer';
import { checkCurrentPassword, clearAttempts, revokeOthers } from './password-login';
import { revokeUserSessions } from './sessions';
import { base32Encode, newTotpSecret, otpauthUri, verifyTotp } from './totp';
import { claimRow } from '@/db/portable';

/**
 * Two-factor sign-in (TOTP) for password accounts. SSO sign-ins are left to the provider's own MFA.
 * Set up → confirm with the current password + a code (a stolen session alone can't lock the owner out) →
 * 10 single-use recovery codes, shown once. Sign-in: password → challenge (5 min, 5 tries, single use) → code.
 */
const RECOVERY_CODES = 10;
const CHALLENGE_TTL_MS = 5 * 60_000;
const CHALLENGE_TRIES = 5;
const MAX_FAILS = 10;
const LOCK_MS = 15 * 60_000;
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const normalizeRecovery = (s: string) => s.toUpperCase().replace(/[^A-Z2-7]/g, '');
/** Recovery codes are stored as HMAC (key from APP_SECRET): a database copy alone can't be brute-forced offline. */
const recoveryHash = (ctx: Ctx, code: string) =>
  crypto.createHmac('sha256', Buffer.from(hkdfSync('sha256', ctx.config.appSecret, '', 'artifactgate:recovery-code', 32))).update(normalizeRecovery(code)).digest('hex');

function newRecoveryCodes(ctx: Ctx): { codes: string[]; hashes: string[] } {
  const codes = Array.from({ length: RECOVERY_CODES }, () => {
    const c = base32Encode(crypto.randomBytes(7)).slice(0, 10); // 50 bits each
    return `${c.slice(0, 5)}-${c.slice(5)}`;
  });
  return { codes, hashes: codes.map((c) => recoveryHash(ctx, c)) };
}

async function sessionOnly(actor: Actor) {
  if (actor.tokenId) throw new Forbidden('not allowed with an API token');
}

export type TwoFactorStatus = {
  enabled: boolean;
  recoveryLeft: number;
  /** Set up but not confirmed yet: what to scan or type into the authenticator app. */
  pending: { key: string; uri: string; qr: string } | null;
};

export async function twoFactorStatus(ctx: Ctx, actor: Actor, email: string): Promise<TwoFactorStatus> {
  const t = await ctx.db.selectFrom('totp_credentials').selectAll().where('user_id', '=', actor.userId).executeTakeFirst();
  const { n } = await ctx.db.selectFrom('totp_recovery_codes').select((eb) => eb.fn.countAll<number>().as('n'))
    .where('user_id', '=', actor.userId).where('used_at', 'is', null).executeTakeFirstOrThrow();
  let pending: TwoFactorStatus['pending'] = null;
  if (t && !t.confirmed_at) {
    const secret = Buffer.from(decryptSecret(ctx.config.appSecret, t.secret_enc, 'totp-seed'), 'base64');
    const uri = otpauthUri(secret, email, `ArtifactGate (${new URL(ctx.config.appUrl).host})`);
    // An SVG data URL for an <img>: no raw HTML in the page.
    const qr = `data:image/svg+xml;base64,${Buffer.from(await QRCode.toString(uri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' })).toString('base64')}`;
    pending = { key: base32Encode(secret).replace(/(.{4})/g, '$1 ').trim(), uri, qr };
  }
  return { enabled: !!t?.confirmed_at, recoveryLeft: Number(n), pending };
}

/** Starts (or restarts) setup: a new seed, not enforced until confirmed. Needs the current password. */
export async function beginTwoFactor(ctx: Ctx, actor: Actor, input: { password: string }): Promise<void> {
  await sessionOnly(actor);
  await checkCurrentPassword(ctx, actor, input.password, 'password');
  const pw = await ctx.db.selectFrom('password_credentials').select('user_id').where('user_id', '=', actor.userId).executeTakeFirst();
  if (!pw) throw new InvalidInput('Two-factor protects password sign-in: set a password first.');
  const now = new Date().toISOString();
  const enc = encryptSecret(ctx.config.appSecret, newTotpSecret().toString('base64'), 'totp-seed');
  await ctx.db.transaction().execute(async (trx) => {
    const t = await trx.selectFrom('totp_credentials').select('confirmed_at').where('user_id', '=', actor.userId).executeTakeFirst();
    if (t?.confirmed_at) throw new Conflict('two-factor is already on');
    await trx.deleteFrom('totp_credentials').where('user_id', '=', actor.userId).execute();
    await trx.insertInto('totp_credentials').values({ user_id: actor.userId, secret_enc: enc, confirmed_at: null, last_step: 0, created_at: now }).execute();
  });
}

type CodeCheck = { ok: 'totp' | 'recovery' } | { ok: null; locked: boolean };

/**
 * A code from the app (or, if allowed, a recovery code) for this user; marks it used. `secretEnc`: only this exact
 * seed counts (confirm checks the seed the user scanned, not one a racing "set up again" put in its place).
 * Wrong codes are counted by the caller with `countFailure`, outside its transaction (a rollback must not undo it).
 */
async function useCode(ctx: Ctx, trx: Transaction<DB>, userId: string, code: string, opts: { confirmed: boolean; recovery: boolean; secretEnc?: string }): Promise<CodeCheck> {
  const digits = code.replace(/\s/g, '');
  const t = await trx.selectFrom('totp_credentials').selectAll().where('user_id', '=', userId).executeTakeFirst();
  if (t?.locked_until && t.locked_until > new Date().toISOString()) return { ok: null, locked: true };
  if (t && opts.secretEnc !== undefined && t.secret_enc !== opts.secretEnc) return { ok: null, locked: false };
  if (t && !!t.confirmed_at === opts.confirmed && /^\d{6}$/.test(digits)) {
    const secret = Buffer.from(decryptSecret(ctx.config.appSecret, t.secret_enc, 'totp-seed'), 'base64');
    const step = verifyTotp(secret, digits, { lastStep: Number(t.last_step) });
    if (step !== null) {
      // Atomic and bound to this seed: two requests with the same code can't both pass.
      const r = await trx.updateTable('totp_credentials').set({ last_step: step, failed_count: 0 })
        .where('user_id', '=', userId).where('secret_enc', '=', t.secret_enc).where('last_step', '<', step).executeTakeFirst();
      if (Number(r.numUpdatedRows) === 1) return { ok: 'totp' };
    }
    return { ok: null, locked: false };
  }
  if (opts.recovery && t?.confirmed_at) {
    const r = await trx.updateTable('totp_recovery_codes').set({ used_at: new Date().toISOString() })
      .where('code_hash', '=', recoveryHash(ctx, code)).where('user_id', '=', userId).where('used_at', 'is', null).executeTakeFirst();
    if (Number(r.numUpdatedRows) === 1) {
      await trx.updateTable('totp_credentials').set({ failed_count: 0 }).where('user_id', '=', userId).execute();
      return { ok: 'recovery' };
    }
  }
  return { ok: null, locked: false };
}

/** One more wrong code for this user (sign-in and settings share it); the 10th in a row locks codes for 15 minutes. */
async function countFailure(ctx: Ctx, userId: string): Promise<void> {
  await ctx.db.updateTable('totp_credentials').set((eb) => ({ failed_count: eb('failed_count', '+', 1) })).where('user_id', '=', userId).execute();
  await ctx.db.updateTable('totp_credentials').set({ failed_count: 0, locked_until: new Date(Date.now() + LOCK_MS).toISOString() })
    .where('user_id', '=', userId).where('failed_count', '>=', MAX_FAILS).execute();
}

const wrongCode = (c: { locked: boolean }) =>
  new InvalidInput(c.locked ? 'Too many wrong codes. Try again in 15 minutes.' : 'That code doesn\'t match.', 'code');

/** Two-factor changed: tell the owner (un-awaited, like other mail; no-op without SMTP). */
function notify(ctx: Ctx, email: string, what: string) {
  void sendMail(ctx, { to: email, subject: `ArtifactGate: two-factor sign-in ${what}`, text: `Two-factor sign-in was ${what} for ${email}.\n\nIf this wasn't you, change your password and contact your ArtifactGate admin.\n${ctx.config.appUrl}/settings/password` });
}

/** Runs a code-checked change: the check and the change in one transaction, a wrong code counted after it. */
async function withCode<T>(ctx: Ctx, userId: string, check: (trx: Transaction<DB>) => Promise<CodeCheck>, change: (trx: Transaction<DB>, how: 'totp' | 'recovery') => Promise<T>): Promise<T> {
  const r: { failed: { locked: boolean } } | { value: T } = await ctx.db.transaction().execute(async (trx) => {
    const c = await check(trx);
    if (c.ok === null) return { failed: { locked: c.locked } };
    return { value: await change(trx, c.ok) };
  });
  if ('failed' in r) {
    if (!r.failed.locked) await countFailure(ctx, userId);
    throw wrongCode(r.failed);
  }
  return r.value;
}

/** Turns it on: current password + a code from the app. Returns the recovery codes (shown once). Other sessions end. */
export async function confirmTwoFactor(ctx: Ctx, actor: Actor, input: { password: string; code: string; keepSessionId?: string }): Promise<string[]> {
  await sessionOnly(actor);
  const u = await checkCurrentPassword(ctx, actor, input.password, 'password');
  const pending = await ctx.db.selectFrom('totp_credentials').select(['secret_enc', 'confirmed_at']).where('user_id', '=', actor.userId).executeTakeFirst();
  if (!pending || pending.confirmed_at) throw new InvalidInput('Start the setup first.', 'code');
  const { codes, hashes } = newRecoveryCodes(ctx);
  await withCode(ctx, actor.userId,
    (trx) => useCode(ctx, trx, actor.userId, input.code, { confirmed: false, recovery: false, secretEnc: pending.secret_enc }),
    async (trx) => {
      const now = new Date().toISOString();
      await trx.updateTable('totp_credentials').set({ confirmed_at: now, failed_count: 0, locked_until: null }).where('user_id', '=', actor.userId).where('secret_enc', '=', pending.secret_enc).execute();
      await trx.deleteFrom('totp_recovery_codes').where('user_id', '=', actor.userId).execute();
      await trx.insertInto('totp_recovery_codes').values(hashes.map((h) => ({ code_hash: h, user_id: actor.userId, used_at: null, created_at: now }))).execute();
      await recordAudit(ctx, { actor, action: 'password.2fa.enabled', targetType: 'user', targetId: actor.userId }, trx);
    });
  // Often turned on after a scare: any other browser signed in to this account is signed out.
  await revokeOthers(ctx, actor.userId, input.keepSessionId ?? null);
  notify(ctx, u.email, 'turned on');
  return codes;
}

/** Turns it off: current password + a code (or a recovery code). Other sessions end. */
export async function disableTwoFactor(ctx: Ctx, actor: Actor, input: { password: string; code: string; keepSessionId?: string }): Promise<void> {
  await sessionOnly(actor);
  const u = await checkCurrentPassword(ctx, actor, input.password, 'password');
  await withCode(ctx, actor.userId,
    (trx) => useCode(ctx, trx, actor.userId, input.code, { confirmed: true, recovery: true }),
    async (trx) => {
      await trx.deleteFrom('totp_credentials').where('user_id', '=', actor.userId).execute();
      await trx.deleteFrom('totp_recovery_codes').where('user_id', '=', actor.userId).execute();
      await recordAudit(ctx, { actor, action: 'password.2fa.disabled', targetType: 'user', targetId: actor.userId }, trx);
    });
  await revokeOthers(ctx, actor.userId, input.keepSessionId ?? null);
  notify(ctx, u.email, 'turned off');
}

/** New recovery codes (the old ones stop working): current password + a code from the app. */
export async function regenerateRecoveryCodes(ctx: Ctx, actor: Actor, input: { password: string; code: string }): Promise<string[]> {
  await sessionOnly(actor);
  await checkCurrentPassword(ctx, actor, input.password, 'password');
  const { codes, hashes } = newRecoveryCodes(ctx);
  await withCode(ctx, actor.userId,
    async (trx) => {
      const c = await useCode(ctx, trx, actor.userId, input.code, { confirmed: true, recovery: false });
      return c.ok === 'recovery' ? { ok: null, locked: false } : c;
    },
    async (trx) => {
      const now = new Date().toISOString();
      await trx.deleteFrom('totp_recovery_codes').where('user_id', '=', actor.userId).execute();
      await trx.insertInto('totp_recovery_codes').values(hashes.map((h) => ({ code_hash: h, user_id: actor.userId, used_at: null, created_at: now }))).execute();
      await recordAudit(ctx, { actor, action: 'password.2fa.recovery_regenerated', targetType: 'user', targetId: actor.userId }, trx);
    });
  return codes;
}

/** Instance admin, for a lost phone and no recovery codes: removes two-factor (the user can set it up again). */
export async function adminResetTwoFactor(ctx: Ctx, actor: Actor, userId: string): Promise<void> {
  await requireInstanceAdmin(ctx, actor);
  await ctx.db.transaction().execute(async (trx) => {
    const r = await trx.deleteFrom('totp_credentials').where('user_id', '=', userId).executeTakeFirst();
    if (!Number(r.numDeletedRows)) throw new NotFound('two-factor setup');
    await trx.deleteFrom('totp_recovery_codes').where('user_id', '=', userId).execute();
    await recordAudit(ctx, { actor, action: 'password.2fa.reset_by_admin', targetType: 'user', targetId: userId }, trx);
  });
  await revokeUserSessions(ctx, userId, actor); // whoever is signed in as them now signs in again (password only)
  const u = await ctx.db.selectFrom('users').select('email').where('id', '=', userId).executeTakeFirst();
  if (u) notify(ctx, u.email, 'removed by an admin');
}

// ── sign-in ──────────────────────────────────────────────────────────────────

export async function hasTwoFactor(ctx: Ctx, userId: string): Promise<boolean> {
  const t = await ctx.db.selectFrom('totp_credentials').select('confirmed_at').where('user_id', '=', userId).executeTakeFirst();
  return !!t?.confirmed_at;
}

/** After a correct password: a one-time token for the code step (the browser keeps it in a short-lived cookie). */
export async function startChallenge(ctx: Ctx, userId: string): Promise<string> {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  await ctx.db.deleteFrom('mfa_challenges').where('expires_at', '<', new Date(now).toISOString()).execute(); // keep the table small
  await ctx.db.insertInto('mfa_challenges').values({ token_hash: sha(token), user_id: userId, attempts: 0, created_at: new Date(now).toISOString(), expires_at: new Date(now + CHALLENGE_TTL_MS).toISOString(), used_at: null }).execute();
  return token;
}

/**
 * The code step. Each try is counted before checking (5 per challenge, then the password is needed again).
 * Returns the user to sign in, or throws one message for every failure.
 */
export async function completeChallenge(ctx: Ctx, input: { token: string; code: string; ip?: string | null }): Promise<{ userId: string }> {
  const bad = (m = 'That code doesn\'t match.') => new InvalidInput(m, 'code');
  if (typeof input.token !== 'string' || !input.token) throw bad('Sign-in expired. Enter your password again.');
  const now = new Date().toISOString();
  const tokenHash = sha(input.token);
  const ch = await claimRow(
    () => ctx.db.selectFrom('mfa_challenges').select(['user_id'])
      .where('token_hash', '=', tokenHash).where('used_at', 'is', null).where('expires_at', '>', now).where('attempts', '<', CHALLENGE_TRIES).executeTakeFirst(),
    () => ctx.db.updateTable('mfa_challenges').set((eb) => ({ attempts: eb('attempts', '+', 1) }))
      .where('token_hash', '=', tokenHash).where('used_at', 'is', null).where('expires_at', '>', now).where('attempts', '<', CHALLENGE_TRIES).executeTakeFirst(),
  );
  if (!ch) throw bad('Sign-in expired or too many tries. Enter your password again.');
  const meta = { ip: input.ip ?? null };
  const r = await ctx.db.transaction().execute(async (trx) => {
    const u = await trx.selectFrom('users').select(['status', 'email']).where('id', '=', ch.user_id).executeTakeFirst();
    if (u?.status !== 'active') return { c: { ok: null, locked: false } as CodeCheck, email: null };
    const c = await useCode(ctx, trx, ch.user_id, String(input.code ?? ''), { confirmed: true, recovery: true });
    if (c.ok) await trx.updateTable('mfa_challenges').set({ used_at: now }).where('token_hash', '=', sha(input.token)).execute();
    return { c, email: u.email };
  });
  if (!r.c.ok) {
    if (!r.c.locked) await countFailure(ctx, ch.user_id);
    count('authFailures', { kind: r.c.locked ? 'totp_locked' : 'totp' });
    await recordAudit(ctx, { actor: SYSTEM, action: 'password.2fa.failed', targetType: 'user', targetId: ch.user_id, metadata: { ...meta, locked: r.c.locked } });
    throw wrongCode(r.c);
  }
  await clearAttempts(ctx, [`email:${r.email}`]); // password + code: now the email counter can start over (see passwordLogin)
  await recordAudit(ctx, { actor: SYSTEM, action: 'password.2fa.passed', targetType: 'user', targetId: ch.user_id, metadata: { ...meta, with: r.c.ok } });
  return { userId: ch.user_id };
}
