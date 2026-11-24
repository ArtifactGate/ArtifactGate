import type { Transaction } from 'kysely';
import type { DB } from '@/db/types';
import { recordAudit } from '@/domain/audit';
import { count } from '@/ops/telemetry';
import { SYSTEM, type Actor, type Ctx } from '@/domain/ctx';
import { Conflict, Forbidden, InvalidInput, NotFound } from '@/domain/errors';
import { checkPasswordPolicy, PepperMissingError, verifyDummy, verifyPassword } from './passwords';
import { checkPepper, hashWithCheckedPepper } from './pepper-check';
import { insertIfAbsent } from '@/db/portable';
import { dbRateLimiter } from '@/ops/rate-limit';

// ── Throttle (auth-hardening §1): check AND count synchronously, before any await. ──
const LIMIT = 5;
const LOCK_MS = 15 * 60e3;
// In-memory per process by default; with RATE_LIMIT_STORE=database every replica shares one count (`attempt` below).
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
const clearMemory = (keys: string[]) => keys.forEach((k) => fails.delete(k));
const undoMemory = (keys: string[]) => keys.forEach((k) => {
  const e = fails.get(k);
  if (e && e.count > 0) e.count--;
});

/** The same 5-per-15-minutes count in `rate_hits`, shared by every replica (a sliding window there). */
const sharedThrottle = (ctx: Ctx) => dbRateLimiter(ctx, 'signin', { windowMs: LOCK_MS, max: LIMIT });

/**
 * Counts a sign-in attempt for every key before anything is checked; false = locked (then nothing is counted).
 * Memory store: `tryAttempt`, synchronous at the call, so call it before the first await. Database store: checks,
 * then records-and-counts each key (insert first, count after), taking its own hits back if any key went over: of N
 * concurrent attempts at most 5 per key get through, on any replica.
 */
export async function attempt(ctx: Ctx, keys: string[]): Promise<boolean> {
  if (ctx.config.rateLimitStore !== 'database') return tryAttempt(keys);
  const t = sharedThrottle(ctx);
  for (const k of keys) if (await t.check(k)) return false;
  const hits = await Promise.all(keys.map((k) => t.hit(k)));
  if (hits.every((h) => h.ok)) return true;
  await Promise.all(keys.filter((_, i) => hits[i].ok).map((k) => t.undo(k)));
  return false;
}
/** A success: this key starts over. */
export const clearAttempts = async (ctx: Ctx, keys: string[]) => {
  if (ctx.config.rateLimitStore !== 'database') return clearMemory(keys);
  await Promise.all(keys.map((k) => sharedThrottle(ctx).clear(k)));
};
/** Takes back one counted attempt (a success shouldn't count against a shared key such as the client IP). */
export const undoAttempt = async (ctx: Ctx, keys: string[]) => {
  if (ctx.config.rateLimitStore !== 'database') return undoMemory(keys);
  await Promise.all(keys.map((k) => sharedThrottle(ctx).undo(k)));
};

export type PasswordLoginResult = { userId: string } | { refused: 'invalid' | 'locked' | 'disabled' };

/** Email + password sign-in. One generic refusal for every "no" so nothing reveals whether an account exists. */
/** `ip` null = no trusted proxy header configured: the per-IP key is skipped (one shared bucket would let anyone lock everyone out). */
export async function passwordLogin(ctx: Ctx, input: { email: string; password: string; ip: string | null }): Promise<PasswordLoginResult> {
  if (!ctx.config.password) return { refused: 'disabled' };
  const email = input.email.trim().toLowerCase();
  const keys = input.ip ? [`email:${email}`, `ip:${input.ip}`] : [`email:${email}`];
  const meta = { email, ip: input.ip };
  if (!(await attempt(ctx, keys))) {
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
  if (!mfa?.confirmed_at) await clearAttempts(ctx, [`email:${email}`]);
  if (input.ip) await undoAttempt(ctx, [`ip:${input.ip}`]);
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
    const set = await insertIfAbsent(trx, trx.insertInto('password_credentials').values({ user_id: u.id, ...h, updated_at: new Date().toISOString() }), ['user_id']);
    if (!set) throw new Conflict('a password is already set; change it instead');
    await recordAudit(ctx, { actor, action: 'password.set', targetType: 'user', targetId: u.id }, trx);
  });
  await revokeOthers(ctx, u.id, input.keepSessionId);
}

/** Change with the current password. Wrong guesses share the login throttle (per user). */
/** The signed-in user's current password, for sensitive changes. Wrong guesses share one throttle per user. */
export async function checkCurrentPassword(ctx: Ctx, actor: Actor, password: string, field = 'current'): Promise<{ id: string; email: string }> {
  const u = await sessionUser(ctx, actor);
  const keys = [`change:${u.id}`];
  if (!(await attempt(ctx, keys))) throw new InvalidInput('Too many attempts. Try again in 15 minutes.', field);
  const row = await ctx.db.selectFrom('password_credentials').select(['hash', 'pepper_version']).where('user_id', '=', u.id).executeTakeFirst();
  if (!row) throw new InvalidInput('No password is set yet.', field);
  const { ok } = await pepperSafe(ctx, async () => {
    await checkPepper(ctx, Number(row.pepper_version));
    return verifyPassword(ctx.config, password, row);
  });
  if (!ok) throw new InvalidInput('Current password is incorrect.', field);
  await clearAttempts(ctx, keys);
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
