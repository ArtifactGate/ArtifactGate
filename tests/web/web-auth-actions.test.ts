import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionUser } from '@/auth/sessions';
import type { Ctx } from '@/domain/ctx';
import { clientIp } from '@/auth/client-ip';
import { hashPassword } from '@/auth/passwords';
import { createInvite } from '@/domain/invites';
import { adminResetLinkAction, changePasswordAction, setPasswordAction } from '@/web/actions';
import { forgotPasswordAction, inviteAccountAction, passwordLoginAction, resetPasswordAction } from '@/web/auth/auth-actions';
import { loadConfig } from '@/config';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
let n = 0;
let u: string;
beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  u = `wa${++n}${Date.now()}`;
  const s = seed(ctx.db);
  await s.user(u);
  await s.user('root', { admin: true });
  await s.entity('acme', 'root');
  await s.member('acme', 'root', 'admin');
});
afterEach(async () => cleanup());

const PW = 'violet tram 42 umbrella';
const as = (id: string, admin = false): SessionUser => ({ userId: id, email: `${id}@x.com`, name: id, isInstanceAdmin: admin, sessionId: 's' });
const form = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};

describe('clientIp', () => {
  const h = (o: Record<string, string>) => new Headers(o);
  it('no trusted header configured → null (never trust client headers)', () => {
    expect(clientIp(h({ 'x-forwarded-for': '1.2.3.4' }), undefined)).toBeNull();
  });
  it('a single-value header is taken as is', () => {
    expect(clientIp(h({ 'cf-connecting-ip': '1.2.3.4' }), 'cf-connecting-ip')).toBe('1.2.3.4');
  });
  it('x-forwarded-for → the last hop (appended by our proxy)', () => {
    expect(clientIp(h({ 'x-forwarded-for': '6.6.6.6, 1.2.3.4' }), 'x-forwarded-for')).toBe('1.2.3.4');
  });
  it('missing header → null', () => expect(clientIp(h({}), 'cf-connecting-ip')).toBeNull());
  it('config reads CLIENT_IP_HEADER lowercased', () => {
    const base = { APP_URL: 'https://a.x', CONTENT_DOMAIN: 'c.x', APP_SECRET: 'x'.repeat(32), DB_DIALECT: 'sqlite', DATABASE_URL: 'file:a', STORAGE_PATH: 'b' };
    expect(loadConfig({ ...base, CLIENT_IP_HEADER: 'CF-Connecting-IP' }).clientIpHeader).toBe('cf-connecting-ip');
  });
});

describe('signed-out actions', () => {
  it('passwordLoginAction: generic error text; success returns userId', async () => {
    await ctx.db.insertInto('password_credentials').values({ user_id: u, ...(await hashPassword(ctx.config, PW)), updated_at: new Date().toISOString() }).execute();
    expect(await passwordLoginAction(ctx, form({ email: `${u}@x.com`, password: 'nope nope nope' }), null)).toEqual({ error: 'Email or password is incorrect.' });
    expect(await passwordLoginAction(ctx, form({ email: `${u}@x.com`, password: PW }), null)).toEqual({ userId: u });
  });

  it('forgotPasswordAction always gives the same answer', async () => {
    const a = await forgotPasswordAction(ctx, form({ email: `${u}@x.com` }), null);
    const b = await forgotPasswordAction(ctx, form({ email: 'ghost@x.com' }), null);
    expect(a).toEqual(b);
    expect(a.ok).toMatch(/If an account exists/);
  });

  it('resetPasswordAction checks the confirmation', async () => {
    await expect(resetPasswordAction(ctx, form({ token: 'agr_x', password: PW, confirm: 'other' }))).rejects.toThrow(/do not match/);
  });

  it('inviteAccountAction creates the account and returns the user', async () => {
    const inv = await createInvite(ctx, { userId: 'root' }, { email: 'fresh@x.com', scope: 'entity', targetId: 'acme', role: 'member' });
    const token = inv.url.split('/invite/')[1];
    await expect(inviteAccountAction(ctx, form({ token, name: 'Fresh', password: PW, confirm: 'x' }))).rejects.toThrow(/do not match/);
    const r = await inviteAccountAction(ctx, form({ token, name: 'Fresh', password: PW, confirm: PW }));
    expect(r.userId).toBeTruthy();
  });
});

describe('signed-in actions', () => {
  it('setPasswordAction then changePasswordAction', async () => {
    const { createSession, getSessionUser } = await import('@/auth/sessions');
    const me = { ...as(u), sessionId: (await getSessionUser(ctx, (await createSession(ctx, u)).cookieValue))!.sessionId };
    await expect(setPasswordAction(ctx, me, form({ password: PW, confirm: 'other' }))).rejects.toThrow(/do not match/);
    await setPasswordAction(ctx, me, form({ password: PW, confirm: PW }));
    await changePasswordAction(ctx, me, form({ current: PW, password: 'another fine pass 9', confirm: 'another fine pass 9' }));
    const r = await ctx.db.selectFrom('audit_events').select('action').where('action', 'in', ['password.set', 'password.changed']).execute();
    expect(r).toHaveLength(2);
  });

  it('adminResetLinkAction: instance admins only', async () => {
    await expect(adminResetLinkAction(ctx, as(u), form({ userId: 'root' }))).rejects.toThrow(/instance admins/);
    expect(await adminResetLinkAction(ctx, as('root', true), form({ userId: u }))).toMatch(/\/reset\/agr_/);
  });
});
