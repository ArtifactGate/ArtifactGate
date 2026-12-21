import { afterEach, describe, expect, it } from 'vitest';
import { testCtx, seed } from '../helpers/seed';
import { clearSessionCookie, createSession, getSessionUser, revokeSession, revokeSessionCookie, revokeUserSessions, sessionCookie } from '@/auth/sessions';
import { isSameOrigin } from '@/auth/origin';

let cleanup: () => Promise<void>;
afterEach(async () => { await cleanup?.(); cleanup = undefined as never; });
const setup = async (over = {}) => {
  const t = await testCtx(over); cleanup = t.cleanup;
  await seed(t.ctx.db).user('alice', { admin: true });
  return t.ctx;
};
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

describe('sessions', () => {
  it('session roundtrip, stores only the hash, revoke works', async () => {
    const ctx = await setup();
    const { cookieValue } = await createSession(ctx, 'alice');
    const u = await getSessionUser(ctx, cookieValue);
    expect(u).toMatchObject({ userId: 'alice', email: 'alice@x.com', name: 'alice', isInstanceAdmin: true });
    const row = await ctx.db.selectFrom('sessions').selectAll().executeTakeFirstOrThrow();
    expect(row.token_hash).not.toBe(cookieValue);
    expect(u!.sessionId).toBe(row.id);
    expect(await getSessionUser(ctx, undefined)).toBeNull();
    expect(await getSessionUser(ctx, 'garbage')).toBeNull();
    await revokeSession(ctx, u!.sessionId);
    expect(await getSessionUser(ctx, cookieValue)).toBeNull();
  });
  it('revokeSessionCookie ends only the session behind that cookie (sign-in replaces the old one)', async () => {
    const ctx = await setup();
    const old = await createSession(ctx, 'alice');
    const other = await createSession(ctx, 'alice');
    await revokeSessionCookie(ctx, old.cookieValue);
    await revokeSessionCookie(ctx, undefined);
    await revokeSessionCookie(ctx, 'garbage');
    expect(await getSessionUser(ctx, old.cookieValue)).toBeNull();
    expect(await getSessionUser(ctx, other.cookieValue)).not.toBeNull();
  });
  it('isSameOrigin: exact app origin only; missing Origin refused', () => {
    const h = (o?: string) => new Headers(o ? { origin: o } : {});
    expect(isSameOrigin(h('https://ag.example.com'), 'https://ag.example.com/')).toBe(true);
    expect(isSameOrigin(h('https://evil.example.com'), 'https://ag.example.com')).toBe(false);
    expect(isSameOrigin(h('http://ag.example.com'), 'https://ag.example.com')).toBe(false);
    expect(isSameOrigin(h('null'), 'https://ag.example.com')).toBe(false);
    expect(isSameOrigin(h(), 'https://ag.example.com')).toBe(false);
  });
  it('expired -> null', async () => {
    const ctx = await setup();
    const { cookieValue } = await createSession(ctx, 'alice');
    await ctx.db.updateTable('sessions').set({ expires_at: ago(1000) }).execute();
    expect(await getSessionUser(ctx, cookieValue)).toBeNull();
  });
  it('idle > 24h -> null', async () => {
    const ctx = await setup();
    const { cookieValue } = await createSession(ctx, 'alice');
    await ctx.db.updateTable('sessions').set({ last_seen_at: ago(25 * 3600e3) }).execute();
    expect(await getSessionUser(ctx, cookieValue)).toBeNull();
  });
  it('bumps last_seen_at only when older than a minute', async () => {
    const ctx = await setup();
    const { cookieValue } = await createSession(ctx, 'alice');
    const seen = async () => (await ctx.db.selectFrom('sessions').select('last_seen_at').executeTakeFirstOrThrow()).last_seen_at;
    const first = await seen();
    await getSessionUser(ctx, cookieValue);
    expect(await seen()).toBe(first);
    const old = ago(5 * 60e3);
    await ctx.db.updateTable('sessions').set({ last_seen_at: old }).execute();
    await getSessionUser(ctx, cookieValue);
    expect(await seen()).not.toBe(old);
  });
  it('deactivated user -> null', async () => {
    const ctx = await setup();
    const { cookieValue } = await createSession(ctx, 'alice');
    await ctx.db.updateTable('users').set({ status: 'deactivated' }).execute();
    expect(await getSessionUser(ctx, cookieValue)).toBeNull();
  });
  it('revokeUserSessions kills all and audits', async () => {
    const ctx = await setup();
    const a = await createSession(ctx, 'alice');
    const b = await createSession(ctx, 'alice');
    await revokeUserSessions(ctx, 'alice');
    expect(await getSessionUser(ctx, a.cookieValue)).toBeNull();
    expect(await getSessionUser(ctx, b.cookieValue)).toBeNull();
    const acts = await ctx.db.selectFrom('audit_events').select('action').execute();
    expect(acts.map((r) => r.action)).toContain('session.revoked_all');
  });
  it('cookie flags: HttpOnly, Lax, Path; Secure only for https', async () => {
    const exp = new Date('2030-01-01T00:00:00Z').toISOString();
    const https = sessionCookie({ appUrl: 'https://a.example.com' } as never, 'v', exp);
    const http = sessionCookie({ appUrl: 'http://localhost:3000' } as never, 'v', exp);
    for (const c of [https, http]) {
      expect(c).toMatch(/^ag_session=v; /);
      for (const a of ['HttpOnly', 'SameSite=Lax', 'Path=/']) expect(c).toContain(a);
    }
    expect(https).toContain('Secure');
    expect(http).not.toContain('Secure');
    expect(https).toContain('Expires=Tue, 01 Jan 2030 00:00:00 GMT');
    expect(clearSessionCookie({ appUrl: 'https://a.example.com' } as never)).toMatch(/^ag_session=; .*Expires=Thu, 01 Jan 1970/);
  });
});
