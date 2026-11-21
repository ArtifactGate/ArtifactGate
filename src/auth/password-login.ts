import type { Transaction } from 'kysely';
import type { DB } from '@/db/types';
import { recordAudit } from '@/domain/audit';
import { count } from '@/ops/telemetry';
import { SYSTEM, type Actor, type Ctx } from '@/domain/ctx';
import { Conflict, Forbidden, InvalidInput, NotFound } from '@/domain/errors';
import { checkPasswordPolicy, PepperMissingError, verifyDummy, verifyPassword } from './passwords';
import { checkPepper, hashWithCheckedPepper } from './pepper-check';

// ── Throttle (auth-hardening §1): check AND count synchronously, before any await. ──
const LIMIT = 5;
const LOCK_MS = 15 * 60e3;
// ponytail: in-memory, per process. Several app replicas each allow 5; move to the DB if you run many.
const fails = new Map<string, { count: number; resetAt: number }>();

const isLocked = (k: string, now: number) => {
  const e = fails.get(k);
  return !!e && e.resetAt > now && e.count >= LIMIT;
};

/** Counts the attempt as a failure up front; false = locked. A success must call clearAttempts. */
export function tryAttempt(keys: string[], now = Date.now()): boolean {
  if (keys.some((k) => isLocked(k, now))) return false;
  if (fails.size > 50_000) for (const [k, e] of fails) if (e.resetAt <= now) fails.delete(k);
  for (const k of keys) {
    const e = fails.get(k);
    if (!e || e.resetAt <= now) fails.set(k, { count: 1, resetAt: now + LOCK_MS });
    else if (++e.count >= LIMIT) e.resetAt = now + LOCK_MS;
  }
  return true;
}
export const clearAttempts = (keys: string[]) => keys.forEach((k) => fails.delete(k));
/** Takes back one counted attempt (a success shouldn't count against a shared key such as the client IP). */
export const undoAttempt = (keys: string[]) => keys.forEach((k) => {
  const e = fails.get(k);
  if (e && e.count > 0) e.count--;
});

export type PasswordLoginResult = { userId: string } | { refused: 'invalid' | 'locked' | 'disabled' };

/** Email + password sign-in. One generic refusal for every "no" so nothing reveals whether an account exists. */
/** `ip` null = no trusted proxy header configured: the per-IP key is skipped (one shared bucket would let anyone lock everyone out). */
export async function passwordLogin(ctx: Ctx, input: { email: string; password: string; ip: string | null }): Promise<PasswordLoginResult> {
  if (!ctx.config.password) return { refused: 'disabled' };
  const email = input.email.trim().toLowerCase();
  const keys = input.ip ? [`email:${email}`, `ip:${input.ip}`] : [`email:${email}`];
  const meta = { email, ip: input.ip };
  if (!tryAttempt(keys)) {
    await recordAudit(ctx, { actor: SYSTEM, action: 'password.login.locked', metadata: meta });
    return { refused: 'locked' };
  }
  const row = await ctx.db.selectFrom('users').leftJoin('password_credentials', 'password_credentials.user_id', 'users.id')
    .select(['users.id', 'users.status', 'users.kind', 'password_credentials.hash', 'password_credentials.pepper_version'])
    .where('users.email', '=', email).executeTakeFirst();

  const fail = async (userId?: string) => {
    count('authFailures', { kind: 'password' });
    await recordAudit(ctx, { actor: SYSTEM, action: 'password.login.failed', ...(userId && { targetType: 'user', targetId: userId }), metadata: meta });
    ctx.log.warn({ email: JSON.stringify(email), ip: input.ip }, 'password login failed');
    return { refused: 'invalid' as const };
  };
  if (!row?.hash || row.pepper_version == null || row.status !== 'active' || row.kind !== 'person') {
    await verifyDummy(ctx.config, input.password); // same bcrypt work as a real check
    return fail(row?.id);
  }
  let result;
  try {
    await checkPepper(ctx, Number(row.pepper_version));
    result = await verifyPassword(ctx.config, input.password, { hash: row.hash, pepper_version: row.pepper_version });
  } catch (e) {
    if (!(e instanceof PepperMissingError)) throw e;
    ctx.log.error({ userId: row.id }, `password login refused: ${e.message}`);
    return fail(row.id);
  }
  if (!result.ok) return fail(row.id);

  // This account's counter is cleared; the IP's only loses this one attempt. Clearing it would let one valid login wipe
  // an attacker's guesses at other accounts; keeping the count would lock out an office NAT after 5 good sign-ins.
  // With two-factor on, the password alone proves little: the email counter is cleared only once the code passes
  // (completeChallenge), so "right password, wrong codes" loops still run into the password throttle.
  const mfa = await ctx.db.selectFrom('totp_credentials').select('confirmed_at').where('user_id', '=', row.id).executeTakeFirst();
  if (!mfa?.confirmed_at) clearAttempts([`email:${email}`]);
  if (input.ip) undoAttempt([`ip:${input.ip}`]);
  if (result.needsRehash) {
    const h = await hashWithCheckedPepper(ctx, input.password);
    await ctx.db.updateTable('password_credentials').set({ ...h, updated_at: new Date().toISOString() }).where('user_id', '=', row.id).execute();
  }
  await recordAudit(ctx, { actor: SYSTEM, action: mfa?.confirmed_at ? 'password.login.code_required' : 'password.login.succeeded', targetType: 'user', targetId: row.id, metadata: meta });
  return { userId: row.id };
}

async function sessionUser(ctx: Ctx, actor: Actor) {
  if (actor.tokenId) throw new Forbidden('not allowed with an API token');
  const u = await ctx.db.selectFrom('users').select(['id', 'email', 'status']).where('id', '=', actor.userId).executeTakeFirst();
  if (!u || u.status !== 'active') throw new NotFound('user');
  return u;
}

function policy(pw: string, email: string) {
  const problem = checkPasswordPolicy(pw, email);
  if (problem) throw new InvalidInput(problem, 'password');
}

/** Signs out every other session of the user and drops half-done (password checked, code pending) sign-ins. */
export const revokeOthers = async (ctx: Ctx, userId: string, keepSessionId: string | null) => {
  let q = ctx.db.deleteFrom('sessions').where('user_id', '=', userId);
  if (keepSessionId) q = q.where('id', '!=', keepSessionId);
  await q.execute();
  await ctx.db.deleteFrom('mfa_challenges').where('user_id', '=', userId).execute();
};

const FRESH_MS = 10 * 60e3;

/** A missing/changed pepper is the operator's problem: a clear message for the user (and the log), never a 500. */
export async function pepperSafe<T>(ctx: Ctx, f: () => Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (e) {
    if (!(e instanceof PepperMissingError)) throw e;
    ctx.log.error(`password change refused: ${e.message}`);
    throw new InvalidInput('Passwords are temporarily unavailable. Ask an administrator.', 'password');
  }
}

/** A new password makes any reset link sent before it pointless (and a leaked one dangerous). */
const killResetLinks = (trx: Transaction<DB>, userId: string) =>
  trx.deleteFrom('auth_tokens').where('user_id', '=', userId).where('purpose', 'in', ['reset', 'admin_reset']).where('used_at', 'is', null).execute();

/**
 * Store a password for a user who has none (e.g. SSO user adding one). Other sessions are signed out.
 * Needs a sign-in from the last 10 minutes: otherwise an old or stolen session could mint a credential that outlives
 * the user's removal at their IdP.
 */
export async function setPassword(ctx: Ctx, actor: Actor, input: { password: string; keepSessionId: string }): Promise<void> {
  const u = await sessionUser(ctx, actor);
  const s = await ctx.db.selectFrom('sessions').select('created_at').where('id', '=', input.keepSessionId).where('user_id', '=', u.id).executeTakeFirst();
  if (!s || Date.now() - Date.parse(s.created_at) > FRESH_MS) {
    throw new InvalidInput('For your security, sign out and sign in again, then set your password within 10 minutes.', 'password');
  }
  policy(input.password, u.email);
  const h = await pepperSafe(ctx, () => hashWithCheckedPepper(ctx, input.password));
  await ctx.db.transaction().execute(async (trx) => {
    await killResetLinks(trx, u.id);
    const r = await trx.insertInto('password_credentials').values({ user_id: u.id, ...h, updated_at: new Date().toISOString() })
      .onConflict((oc) => oc.column('user_id').doNothing()).returning('user_id').executeTakeFirst();
    if (!r) throw new Conflict('a password is already set; change it instead');
    await recordAudit(ctx, { actor, action: 'password.set', targetType: 'user', targetId: u.id }, trx);
  });
  await revokeOthers(ctx, u.id, input.keepSessionId);
}

/** Change with the current password. Wrong guesses share the login throttle (per user). */
/** The signed-in user's current password, for sensitive changes. Wrong guesses share one throttle per user. */
export async function checkCurrentPassword(ctx: Ctx, actor: Actor, password: string, field = 'current'): Promise<{ id: string; email: string }> {
  const u = await sessionUser(ctx, actor);
  const keys = [`change:${u.id}`];
  if (!tryAttempt(keys)) throw new InvalidInput('Too many attempts. Try again in 15 minutes.', field);
  const row = await ctx.db.selectFrom('password_credentials').select(['hash', 'pepper_version']).where('user_id', '=', u.id).executeTakeFirst();
  if (!row) throw new InvalidInput('No password is set yet.', field);
  const { ok } = await pepperSafe(ctx, async () => {
    await checkPepper(ctx, Number(row.pepper_version));
    return verifyPassword(ctx.config, password, row);
  });
  if (!ok) throw new InvalidInput('Current password is incorrect.', field);
  clearAttempts(keys);
  return u;
}

export async function changePassword(ctx: Ctx, actor: Actor, input: { current: string; next: string; keepSessionId: string }): Promise<void> {
  const u = await checkCurrentPassword(ctx, actor, input.current);
  policy(input.next, u.email);
  const h = await pepperSafe(ctx, () => hashWithCheckedPepper(ctx, input.next));
  await ctx.db.transaction().execute(async (trx) => {
    await trx.updateTable('password_credentials').set({ ...h, updated_at: new Date().toISOString() }).where('user_id', '=', u.id).execute();
    await killResetLinks(trx, u.id);
    await recordAudit(ctx, { actor, action: 'password.changed', targetType: 'user', targetId: u.id }, trx);
  });
  await revokeOthers(ctx, u.id, input.keepSessionId);
}

/** For the account Password tab. */
export async function passwordStatus(ctx: Ctx, actor: Actor): Promise<{ hasPassword: boolean; emailVerifiedAt: string | null }> {
  const u = await ctx.db.selectFrom('users').leftJoin('password_credentials', 'password_credentials.user_id', 'users.id')
    .select(['users.email_verified_at', 'password_credentials.user_id as pw']).where('users.id', '=', actor.userId).executeTakeFirst();
  if (!u) throw new NotFound('user');
  return { hasPassword: !!u.pw, emailVerifiedAt: u.email_verified_at };
}
