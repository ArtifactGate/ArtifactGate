import crypto from 'node:crypto';
import type { Config } from '@/config';
import { recordAudit } from '@/domain/audit';
import { SYSTEM, type AnyActor, type Ctx } from '@/domain/ctx';

const ABSOLUTE_TTL_MS = 7 * 24 * 3600e3;
const IDLE_TTL_MS = 24 * 3600e3;
const BUMP_AFTER_MS = 60e3;
export const SESSION_COOKIE = 'ag_session';

export type SessionUser = { userId: string; email: string; name: string; isInstanceAdmin: boolean; sessionId: string };

const hash = (v: string) => crypto.createHash('sha256').update(v).digest('hex');

export async function createSession(ctx: Ctx, userId: string): Promise<{ cookieValue: string; expiresAt: string }> {
  const cookieValue = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  const expiresAt = new Date(now + ABSOLUTE_TTL_MS).toISOString();
  await ctx.db.insertInto('sessions').values({
    id: crypto.randomUUID(), user_id: userId, token_hash: hash(cookieValue),
    created_at: new Date(now).toISOString(), last_seen_at: new Date(now).toISOString(), expires_at: expiresAt,
  }).execute();
  return { cookieValue, expiresAt };
}

/** `touch: false` (background polling): checks the session without counting as activity, so an unattended open tab
 * still goes idle after 24 h. */
export async function getSessionUser(ctx: Ctx, cookieValue: string | undefined, opts: { touch?: boolean } = {}): Promise<SessionUser | null> {
  if (!cookieValue) return null;
  const r = await ctx.db.selectFrom('sessions').innerJoin('users', 'users.id', 'sessions.user_id')
    .select(['sessions.id as sid', 'sessions.last_seen_at', 'sessions.expires_at', 'users.id as uid', 'users.email', 'users.name', 'users.status', 'users.is_instance_admin'])
    .where('sessions.token_hash', '=', hash(cookieValue)).executeTakeFirst();
  const now = Date.now();
  if (!r || r.status !== 'active' || Date.parse(r.expires_at) <= now || now - Date.parse(r.last_seen_at) > IDLE_TTL_MS) return null;
  if (opts.touch !== false && now - Date.parse(r.last_seen_at) > BUMP_AFTER_MS) {
    await ctx.db.updateTable('sessions').set({ last_seen_at: new Date(now).toISOString() }).where('id', '=', r.sid).execute();
  }
  return { userId: r.uid, email: r.email, name: r.name, isInstanceAdmin: Number(r.is_instance_admin) === 1, sessionId: r.sid };
}

export async function revokeSession(ctx: Ctx, sessionId: string): Promise<void> {
  await ctx.db.deleteFrom('sessions').where('id', '=', sessionId).execute();
}

/** Ends the session behind a cookie value, if any (a new sign-in replaces the browser's previous session). */
export async function revokeSessionCookie(ctx: Ctx, cookieValue: string | undefined): Promise<void> {
  if (cookieValue) await ctx.db.deleteFrom('sessions').where('token_hash', '=', hash(cookieValue)).execute();
}

export async function revokeUserSessions(ctx: Ctx, userId: string, actor: AnyActor = SYSTEM): Promise<void> {
  await ctx.db.transaction().execute(async (trx) => {
    await trx.deleteFrom('sessions').where('user_id', '=', userId).execute();
    await trx.deleteFrom('mfa_challenges').where('user_id', '=', userId).execute(); // a half-done sign-in ends too
    await recordAudit(ctx, { actor, action: 'session.revoked_all', targetType: 'user', targetId: userId }, trx);
  });
}

/** Set-Cookie value for our first-party cookies: HttpOnly, SameSite=Lax, Path=/, Secure when APP_URL is https. */
/** GC: sessions past their absolute or idle lifetime (no longer usable) are only ever read again by nothing. */
export async function pruneSessions(ctx: Ctx, now = Date.now()): Promise<void> {
  await ctx.db.deleteFrom('sessions').where((eb) => eb.or([
    eb('expires_at', '<', new Date(now).toISOString()),
    eb('last_seen_at', '<', new Date(now - IDLE_TTL_MS).toISOString()),
  ])).execute();
}

export const cookieHeader = (config: Pick<Config, 'appUrl'>, name: string, value: string, life: { expires: Date } | { maxAge: number }) =>
  `${name}=${value}; ${'expires' in life ? `Expires=${life.expires.toUTCString()}` : `Max-Age=${life.maxAge}`}; Path=/; HttpOnly; SameSite=Lax${config.appUrl.startsWith('https://') ? '; Secure' : ''}`;
const cookie = (config: Pick<Config, 'appUrl'>, value: string, expires: Date) => cookieHeader(config, SESSION_COOKIE, value, { expires });

export const sessionCookie = (config: Pick<Config, 'appUrl'>, value: string, expiresAt: string) => cookie(config, value, new Date(expiresAt));
export const clearSessionCookie = (config: Pick<Config, 'appUrl'>) => cookie(config, '', new Date(0));
