import crypto from 'node:crypto';
import type { Transaction } from 'kysely';
import QRCode from 'qrcode';
import { decryptSecret, encryptSecret } from '@/crypto';
import type { DB } from '@/db/types';
import { recordAudit } from '@/domain/audit';
import { SYSTEM, type Actor, type Ctx } from '@/domain/ctx';
import { Conflict, Forbidden, InvalidInput, NotFound } from '@/domain/errors';
import { requireInstanceAdmin } from '@/domain/users';
import { checkCurrentPassword } from './password-login';
import { base32Encode, newTotpSecret, otpauthUri, verifyTotp } from './totp';

/**
 * Two-factor sign-in (TOTP) for password accounts. SSO sign-ins are left to the provider's own MFA.
 * Set up → confirm with the current password + a code (a stolen session alone can't lock the owner out) →
 * 10 single-use recovery codes, shown once. Sign-in: password → challenge (5 min, 5 tries, single use) → code.
 */
const RECOVERY_CODES = 10;
const CHALLENGE_TTL_MS = 5 * 60_000;
const CHALLENGE_TRIES = 5;
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const normalizeRecovery = (s: string) => s.toUpperCase().replace(/[^A-Z2-7]/g, '');

function newRecoveryCodes(): { codes: string[]; hashes: string[] } {
  const codes = Array.from({ length: RECOVERY_CODES }, () => {
    const c = base32Encode(crypto.randomBytes(7)).slice(0, 10); // 50 bits each
    return `${c.slice(0, 5)}-${c.slice(5)}`;
  });
  return { codes, hashes: codes.map((c) => sha(normalizeRecovery(c))) };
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

/** Starts (or restarts) setup: a new seed, not enforced until confirmed. */
export async function beginTwoFactor(ctx: Ctx, actor: Actor): Promise<void> {
  await sessionOnly(actor);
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

/** A code from the app (or, if allowed, a recovery code) for this user; marks it used. False = wrong. */
async function useCode(ctx: Ctx, trx: Transaction<DB>, userId: string, code: string, opts: { confirmed: boolean; recovery: boolean }): Promise<'totp' | 'recovery' | null> {
  const digits = code.replace(/\s/g, '');
  const t = await trx.selectFrom('totp_credentials').selectAll().where('user_id', '=', userId).executeTakeFirst();
  if (t && !!t.confirmed_at === opts.confirmed && /^\d{6}$/.test(digits)) {
    const secret = Buffer.from(decryptSecret(ctx.config.appSecret, t.secret_enc, 'totp-seed'), 'base64');
    const step = verifyTotp(secret, digits, { lastStep: Number(t.last_step) });
    if (step !== null) {
      // Atomic: two requests with the same code can't both pass.
      const r = await trx.updateTable('totp_credentials').set({ last_step: step }).where('user_id', '=', userId).where('last_step', '<', step).executeTakeFirst();
      if (Number(r.numUpdatedRows) === 1) return 'totp';
    }
    return null;
  }
  if (opts.recovery && t?.confirmed_at) {
    const r = await trx.updateTable('totp_recovery_codes').set({ used_at: new Date().toISOString() })
      .where('code_hash', '=', sha(normalizeRecovery(code))).where('user_id', '=', userId).where('used_at', 'is', null).executeTakeFirst();
    if (Number(r.numUpdatedRows) === 1) return 'recovery';
  }
  return null;
}

/** Turns it on: current password + a code from the app. Returns the recovery codes (shown once). */
export async function confirmTwoFactor(ctx: Ctx, actor: Actor, input: { password: string; code: string }): Promise<string[]> {
  await sessionOnly(actor);
  await checkCurrentPassword(ctx, actor, input.password, 'password');
  const { codes, hashes } = newRecoveryCodes();
  await ctx.db.transaction().execute(async (trx) => {
    if (!(await useCode(ctx, trx, actor.userId, input.code, { confirmed: false, recovery: false }))) {
      throw new InvalidInput('That code doesn\'t match. Check the time on your phone and use the newest code.', 'code');
    }
    const now = new Date().toISOString();
    await trx.updateTable('totp_credentials').set({ confirmed_at: now }).where('user_id', '=', actor.userId).execute();
    await trx.deleteFrom('totp_recovery_codes').where('user_id', '=', actor.userId).execute();
    await trx.insertInto('totp_recovery_codes').values(hashes.map((h) => ({ code_hash: h, user_id: actor.userId, used_at: null, created_at: now }))).execute();
    await recordAudit(ctx, { actor, action: 'password.2fa.enabled', targetType: 'user', targetId: actor.userId }, trx);
  });
  return codes;
}

/** Turns it off: current password + a code (or a recovery code). */
export async function disableTwoFactor(ctx: Ctx, actor: Actor, input: { password: string; code: string }): Promise<void> {
  await sessionOnly(actor);
  await checkCurrentPassword(ctx, actor, input.password, 'password');
  await ctx.db.transaction().execute(async (trx) => {
    if (!(await useCode(ctx, trx, actor.userId, input.code, { confirmed: true, recovery: true }))) throw new InvalidInput('That code doesn\'t match.', 'code');
    await trx.deleteFrom('totp_credentials').where('user_id', '=', actor.userId).execute();
    await trx.deleteFrom('totp_recovery_codes').where('user_id', '=', actor.userId).execute();
    await recordAudit(ctx, { actor, action: 'password.2fa.disabled', targetType: 'user', targetId: actor.userId }, trx);
  });
}

/** New recovery codes (the old ones stop working): needs a code from the app. */
export async function regenerateRecoveryCodes(ctx: Ctx, actor: Actor, input: { code: string }): Promise<string[]> {
  await sessionOnly(actor);
  const { codes, hashes } = newRecoveryCodes();
  await ctx.db.transaction().execute(async (trx) => {
    if ((await useCode(ctx, trx, actor.userId, input.code, { confirmed: true, recovery: false })) !== 'totp') throw new InvalidInput('That code doesn\'t match.', 'code');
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
export async function completeChallenge(ctx: Ctx, input: { token: string; code: string }): Promise<{ userId: string }> {
  const bad = (m = 'That code doesn\'t match.') => new InvalidInput(m, 'code');
  if (typeof input.token !== 'string' || !input.token) throw bad('Sign-in expired. Enter your password again.');
  const now = new Date().toISOString();
  const ch = await ctx.db.updateTable('mfa_challenges').set((eb) => ({ attempts: eb('attempts', '+', 1) }))
    .where('token_hash', '=', sha(input.token)).where('used_at', 'is', null).where('expires_at', '>', now).where('attempts', '<', CHALLENGE_TRIES)
    .returning(['user_id']).executeTakeFirst();
  if (!ch) throw bad('Sign-in expired or too many tries. Enter your password again.');
  const how = await ctx.db.transaction().execute(async (trx) => {
    const u = await trx.selectFrom('users').select('status').where('id', '=', ch.user_id).executeTakeFirst();
    if (u?.status !== 'active') return null;
    const used = await useCode(ctx, trx, ch.user_id, String(input.code ?? ''), { confirmed: true, recovery: true });
    if (used) await trx.updateTable('mfa_challenges').set({ used_at: now }).where('token_hash', '=', sha(input.token)).execute();
    return used;
  });
  if (!how) {
    await recordAudit(ctx, { actor: SYSTEM, action: 'password.2fa.failed', targetType: 'user', targetId: ch.user_id });
    throw bad();
  }
  await recordAudit(ctx, { actor: SYSTEM, action: 'password.2fa.passed', targetType: 'user', targetId: ch.user_id, metadata: { with: how } });
  return { userId: ch.user_id };
}
