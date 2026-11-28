import crypto from 'node:crypto';
import type { Transaction } from 'kysely';
import type { DB } from '@/db/types';
import { recordAudit } from '@/domain/audit';
import { SYSTEM, type Actor, type Ctx } from '@/domain/ctx';
import { InvalidInput, NotFound } from '@/domain/errors';
import { acceptInvitesForEmail } from '@/domain/invites';
import { requireInstanceAdmin } from '@/domain/users';
import { sendMail } from './mailer';
import { checkPasswordPolicy, verifyPassword } from './passwords';
import { hashWithCheckedPepper } from './pepper-check';
import { limitsFor } from '@/ops/rate-limit';
import { clearAttempts, pepperSafe } from './password-login';

// admin_reset = a link an instance admin copies by hand: it resets the password but proves nothing about the mailbox.
type Purpose = 'reset' | 'admin_reset' | 'verify';
const TTL_MS: Record<Purpose, number> = { reset: 3600e3, admin_reset: 3600e3, verify: 24 * 3600e3 };
const PREFIX: Record<Purpose, string> = { reset: 'agr_', admin_reset: 'agr_', verify: 'agv_' };
const KIN: Record<Purpose, Purpose[]> = { reset: ['reset', 'admin_reset'], admin_reset: ['reset', 'admin_reset'], verify: ['verify'] };
const hash = (v: string) => crypto.createHash('sha256').update(v).digest('hex');
const iso = (ms = Date.now()) => new Date(ms).toISOString();

/** New single-use token; earlier unused tokens of the same purpose for this user stop working. */
async function issueToken(ctx: Ctx, userId: string, purpose: Purpose): Promise<string> {
  const token = `${PREFIX[purpose]}${crypto.randomBytes(32).toString('base64url')}`;
  await ctx.db.transaction().execute(async (trx) => {
    await trx.deleteFrom('auth_tokens').where('user_id', '=', userId).where('purpose', 'in', KIN[purpose]).execute();
    await trx.insertInto('auth_tokens').values({
      id: crypto.randomUUID(), user_id: userId, purpose, token_hash: hash(token), expires_at: iso(Date.now() + TTL_MS[purpose]), used_at: null, created_at: iso(),
    }).execute();
  });
  return token;
}

const invalid = () => new InvalidInput('This link is not valid or has expired.', 'token');

/** The live token's user (active only), without using it up. */
async function peekToken(ctx: Ctx, token: string, purposes: Purpose[]) {
  const r = await ctx.db.selectFrom('auth_tokens').innerJoin('users', 'users.id', 'auth_tokens.user_id')
    .select(['users.id', 'users.email', 'users.status', 'users.kind', 'auth_tokens.purpose'])
    .where('auth_tokens.token_hash', '=', hash(token)).where('auth_tokens.purpose', 'in', purposes)
    .where('auth_tokens.used_at', 'is', null).where('auth_tokens.expires_at', '>', iso()).executeTakeFirst();
  if (!r || r.status !== 'active' || r.kind !== 'person') throw invalid();
  return r;
}

/** Atomically marks the token used; a concurrent second use loses. */
async function consumeToken(trx: Transaction<DB>, token: string, purposes: Purpose[], userId: string): Promise<void> {
  const r = await trx.updateTable('auth_tokens').set({ used_at: iso() })
    .where('token_hash', '=', hash(token)).where('purpose', 'in', purposes).where('user_id', '=', userId)
    .where('used_at', 'is', null).where('expires_at', '>', iso()).executeTakeFirst();
  if (Number(r.numUpdatedRows) !== 1) throw invalid();
}

// Reset-request limits. With a trusted client IP: 3 / hour per (email, IP), so one other IP can't use up someone's
// budget; a 10 / hour ceiling per email caps mailbox flooding (an attacker with 4+ IPs can still reach that ceiling and
// block requests for the rest of the hour); 10 / hour per IP. Without a client IP: 3 / hour per email.
// The counters are LIMITS.reset* (shared across replicas with RATE_LIMIT_STORE=database).

/** "Forgot password". Always resolves the same way; mails a link only to an active account, in the background. */
/** GC: reset and verify links past their lifetime (used or not) can never be redeemed. */
export async function pruneAuthTokens(ctx: Ctx, now = Date.now()): Promise<void> {
  await ctx.db.deleteFrom('auth_tokens').where('expires_at', '<', iso(now)).execute();
}

export async function requestPasswordReset(ctx: Ctx, input: { email: string; ip: string | null }): Promise<void> {
  const email = input.email.trim().toLowerCase();
  // Both counters advance before deciding (no short-circuit), so one key can't be probed through the other.
  const limits = limitsFor(ctx);
  const [okEmail, okCeiling, okIp] = (await Promise.all([
    limits.resetPerEmail.hit(input.ip ? `${email}\n${input.ip}` : email),
    input.ip ? limits.resetPerEmailCeiling.hit(email) : { ok: true as const },
    input.ip ? limits.resetPerIp.hit(input.ip) : { ok: true as const },
  ])).map((r) => r.ok);
  if (!okEmail || !okCeiling || !okIp || !ctx.config.password) return;
  const u = await ctx.db.selectFrom('users').select(['id', 'status', 'kind']).where('email', '=', email).executeTakeFirst();
  if (!u || u.status !== 'active' || u.kind !== 'person') return; // service accounts never get a password
  const token = await issueToken(ctx, u.id, 'reset');
  await recordAudit(ctx, { actor: SYSTEM, action: 'password.reset.requested', targetType: 'user', targetId: u.id, metadata: { email, ip: input.ip } });
  // Not awaited: the reply must not take longer for real accounts than for unknown ones.
  void sendMail(ctx, {
    to: email, subject: 'Reset your ArtifactGate password',
    text: `Someone asked to reset the password for ${email}.\n\nSet a new password (link valid for 1 hour):\n${ctx.config.appUrl}/reset/${token}\n\nIf this wasn't you, ignore this email.`,
  });
}

/** Instance admin hands a reset link to a user by hand (no SMTP needed). */
export async function adminResetLink(ctx: Ctx, actor: Actor, userId: string): Promise<string> {
  await requireInstanceAdmin(ctx, actor);
  const u = await ctx.db.selectFrom('users').select(['id', 'status', 'kind']).where('id', '=', userId).executeTakeFirst();
  if (!u || u.status !== 'active') throw new NotFound('user');
  if (u.kind !== 'person') throw new InvalidInput('service accounts have no password', 'userId');
  const token = await issueToken(ctx, u.id, 'admin_reset');
  await recordAudit(ctx, { actor, action: 'password.reset.requested', targetType: 'user', targetId: u.id, metadata: { by: 'admin' } });
  return `${ctx.config.appUrl}/reset/${token}`;
}

/** Sets a new password from a reset link, signs out every session and revokes every API token. Only a mailed link proves the mailbox (email verified). */
export async function resetPassword(ctx: Ctx, input: { token: string; password: string }): Promise<{ userId: string }> {
  const u = await peekToken(ctx, input.token, KIN.reset);
  const problem = checkPasswordPolicy(input.password, u.email);
  if (problem) throw new InvalidInput(problem, 'password'); // before consuming, so a weak first try keeps the link usable
  const h = await pepperSafe(ctx, () => hashWithCheckedPepper(ctx, input.password));
  await ctx.db.transaction().execute(async (trx) => {
    await consumeToken(trx, input.token, [u.purpose], u.id);
    const at = iso();
    await trx.insertInto('password_credentials').values({ user_id: u.id, ...h, updated_at: at })
      .onConflict((oc) => oc.column('user_id').doUpdateSet({ hash: h.hash, pepper_version: h.pepper_version, updated_at: at })).execute();
    if (u.purpose === 'reset') {
      const first = await trx.updateTable('users').set({ email_verified_at: at }).where('id', '=', u.id).where('email_verified_at', 'is', null).executeTakeFirst();
      // First proof of the mailbox: whoever held the invite link before it may have minted tokens or linked an SSO identity.
      if (Number(first.numUpdatedRows) === 1) {
        await trx.deleteFrom('identities').where('user_id', '=', u.id).execute();
        await acceptInvitesForEmail(ctx, trx, u.id, u.email); // held back at invite sign-up
      }
    }
    // A reset is what someone does after a compromise: whatever the old password let an attacker mint goes too
    // (API tokens, and with them OAuth sign-ins, whose live `MCP:` token this revokes).
    const tokens = await trx.updateTable('api_tokens').set({ revoked_at: at }).where('user_id', '=', u.id).where('revoked_at', 'is', null).executeTakeFirst();
    await trx.deleteFrom('sessions').where('user_id', '=', u.id).execute();
    await trx.deleteFrom('mfa_challenges').where('user_id', '=', u.id).execute();
    await recordAudit(ctx, { actor: SYSTEM, action: 'password.reset.completed', targetType: 'user', targetId: u.id, metadata: { via: u.purpose, tokensRevoked: Number(tokens.numUpdatedRows) } }, trx);
  });
  await clearAttempts(ctx, [`email:${u.email}`]); // a fresh password starts with a clean sign-in counter
  return { userId: u.id };
}

/** Mails the signed-in user a link proving their address. false = no SMTP or the send failed. */
export async function sendVerification(ctx: Ctx, actor: Actor): Promise<boolean> {
  if (actor.tokenId || !ctx.config.mail) return false;
  const u = await ctx.db.selectFrom('users').select(['id', 'email', 'status']).where('id', '=', actor.userId).executeTakeFirst();
  if (!u || u.status !== 'active') throw new NotFound('user');
  const token = await issueToken(ctx, u.id, 'verify');
  return sendMail(ctx, {
    to: u.email, subject: 'Confirm your email for ArtifactGate',
    text: `Confirm that ${u.email} is your address (link valid for 24 hours):\n${ctx.config.appUrl}/verify/${token}\n`,
  });
}

/**
 * Confirming a password account takes its password too: the inviter can pre-create the invitee's account with a
 * password of their choosing, and a mailbox click alone would hand the victim that account. Mailbox + password proves
 * the same person set it up. A mailbox owner who doesn't know the password uses "forgot password" instead.
 */
export async function verifyEmail(ctx: Ctx, token: string, password = ''): Promise<{ userId: string }> {
  const u = await peekToken(ctx, token, KIN.verify);
  const pw = await ctx.db.selectFrom('password_credentials').select(['hash', 'pepper_version']).where('user_id', '=', u.id).executeTakeFirst();
  if (pw && !(await verifyPassword(ctx.config, password, pw)).ok) {
    throw new InvalidInput('Wrong password. If you did not set up this account, use "Forgot password" instead.', 'password');
  }
  await ctx.db.transaction().execute(async (trx) => {
    await consumeToken(trx, token, KIN.verify, u.id);
    const first = await trx.updateTable('users').set({ email_verified_at: iso() }).where('id', '=', u.id).where('email_verified_at', 'is', null).executeTakeFirst();
    if (Number(first.numUpdatedRows) === 1) await acceptInvitesForEmail(ctx, trx, u.id, u.email); // held back at invite sign-up
    await recordAudit(ctx, { actor: SYSTEM, action: 'email.verified', targetType: 'user', targetId: u.id }, trx);
  });
  return { userId: u.id };
}
