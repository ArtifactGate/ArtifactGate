import { afterEach, describe, expect, it } from 'vitest';
import { testCtx, seed } from '../helpers/seed';
import { changePassword, passwordLogin, setPassword, tryAttempt } from '@/auth/password-login';
import { hashPassword } from '@/auth/passwords';
import { createSession, getSessionUser } from '@/auth/sessions';
import type { Ctx } from '@/domain/ctx';
import type { Config } from '@/config';

let cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const c of cleanups.reverse()) await c(); cleanups = []; });

const PW = 'violet tram 42 umbrella';
let n = 0;
/** Unique email + IP per test: the throttle is process-wide. */
const setup = async (over: Partial<Config> = {}) => {
  const t = await testCtx(over); cleanups.push(t.cleanup);
  const id = `pw${++n}${Date.now()}`;
  await seed(t.ctx.db).user(id);
  return { ctx: t.ctx, id, email: `${id}@x.com`, ip: `10.0.${n}.1` };
};
const withPassword = async (ctx: Ctx, userId: string, pw = PW, cfg: Pick<Config, 'password' | 'bcryptRounds'> = ctx.config) => {
  const h = await hashPassword(cfg, pw);
  await ctx.db.insertInto('password_credentials').values({ user_id: userId, ...h, updated_at: new Date().toISOString() }).execute();
};
const audits = (ctx: Ctx, action: string) => ctx.db.selectFrom('audit_events').selectAll().where('action', '=', action).execute();

describe('tryAttempt', () => {
  it('admits exactly 5 synchronous attempts per key', () => {
    const k = [`email:burst-${Date.now()}`];
    expect(Array.from({ length: 20 }, () => tryAttempt(k)).filter(Boolean)).toHaveLength(5);
  });
});

describe('passwordLogin', () => {
  it('correct password → userId; audited', async () => {
    const { ctx, id, email, ip } = await setup();
    await withPassword(ctx, id);
    expect(await passwordLogin(ctx, { email: email.toUpperCase(), password: PW, ip })).toEqual({ userId: id });
    expect(await audits(ctx, 'password.login.succeeded')).toHaveLength(1);
  });

  it('wrong password and unknown email give the same refusal', async () => {
    const { ctx, id, email, ip } = await setup();
    await withPassword(ctx, id);
    expect(await passwordLogin(ctx, { email, password: 'nope nope nope', ip })).toEqual({ refused: 'invalid' });
    expect(await passwordLogin(ctx, { email: `ghost${n}@x.com`, password: PW, ip: `${ip}9` })).toEqual({ refused: 'invalid' });
    expect(await passwordLogin(ctx, { email: 'not an email', password: PW, ip: `${ip}8` })).toEqual({ refused: 'invalid' });
    expect(await audits(ctx, 'password.login.failed')).toHaveLength(3);
  });

  it('user without a password → invalid', async () => {
    const { ctx, email, ip } = await setup();
    expect(await passwordLogin(ctx, { email, password: PW, ip })).toEqual({ refused: 'invalid' });
  });

  it('deactivated user → invalid even with the right password', async () => {
    const { ctx, id, email, ip } = await setup();
    await withPassword(ctx, id);
    await ctx.db.updateTable('users').set({ status: 'deactivated' }).where('id', '=', id).execute();
    expect(await passwordLogin(ctx, { email, password: PW, ip })).toEqual({ refused: 'invalid' });
  });

  // The memory store's exact guarantee (the shared store's "at most 5" is in tests/ops/multi-replica.test.ts).
  it('20 concurrent wrong passwords → exactly 5 evaluated, the rest locked; then even the right one is locked', async () => {
    const { ctx, id, email, ip } = await setup({ rateLimitStore: 'memory' });
    await withPassword(ctx, id);
    const r = await Promise.all(Array.from({ length: 20 }, () => passwordLogin(ctx, { email, password: 'wrong wrong wrong', ip })));
    expect(r.filter((x) => 'refused' in x && x.refused === 'invalid')).toHaveLength(5);
    expect(r.filter((x) => 'refused' in x && x.refused === 'locked')).toHaveLength(15);
    expect(await audits(ctx, 'password.login.failed')).toHaveLength(5);
    expect(await passwordLogin(ctx, { email, password: PW, ip: '192.0.2.77' })).toEqual({ refused: 'locked' });
  });

  it('IP lock covers other emails from the same IP', async () => {
    const { ctx, ip } = await setup();
    for (let i = 0; i < 5; i++) await passwordLogin(ctx, { email: `spray${i}-${n}@x.com`, password: PW, ip });
    expect(await passwordLogin(ctx, { email: `spray9-${n}@x.com`, password: PW, ip })).toEqual({ refused: 'locked' });
  });

  it('success clears the failure count for that email', async () => {
    const { ctx, id, email } = await setup();
    const ip = null; // the email counter alone (a success never clears the IP's, see below)
    await withPassword(ctx, id);
    for (let i = 0; i < 4; i++) await passwordLogin(ctx, { email, password: 'wrong wrong wrong', ip });
    expect(await passwordLogin(ctx, { email, password: PW, ip })).toEqual({ userId: id });
    for (let i = 0; i < 4; i++) await passwordLogin(ctx, { email, password: 'wrong wrong wrong', ip });
    expect(await passwordLogin(ctx, { email, password: PW, ip })).toEqual({ userId: id });
  });

  it('a successful login does not reset the per-IP counter (no laundering guesses at other accounts)', async () => {
    const { ctx, id, email, ip } = await setup();
    await withPassword(ctx, id);
    for (let i = 0; i < 4; i++) await passwordLogin(ctx, { email: `victim${i}-${n}@x.com`, password: 'guess guess guess', ip });
    expect(await passwordLogin(ctx, { email, password: PW, ip })).toEqual({ userId: id }); // gives back only its own count
    // Had the success cleared the IP counter, 5 more guesses would be evaluated; instead only one is.
    expect(await passwordLogin(ctx, { email: `victim8-${n}@x.com`, password: 'guess guess guess', ip })).toEqual({ refused: 'invalid' });
    expect(await passwordLogin(ctx, { email: `victim9-${n}@x.com`, password: 'guess guess guess', ip })).toEqual({ refused: 'locked' });
  });

  it('many correct sign-ins from one IP (office NAT) are never locked out', async () => {
    const { ctx, ip } = await setup();
    for (let i = 0; i < 8; i++) {
      const u = `nat${i}-${n}`;
      await seed(ctx.db).user(u);
      await withPassword(ctx, u);
      expect(await passwordLogin(ctx, { email: `${u}@x.com`, password: PW, ip })).toEqual({ userId: u });
    }
  });

  it('old pepper version logs in and the hash is upgraded', async () => {
    const old = { pepper: 'o'.repeat(32), version: 1 };
    const { ctx, id, email, ip } = await setup({ password: { pepper: 'n'.repeat(32), version: 2, previous: old } });
    await withPassword(ctx, id, PW, { password: old, bcryptRounds: 4 });
    expect(await passwordLogin(ctx, { email, password: PW, ip })).toEqual({ userId: id });
    const row = await ctx.db.selectFrom('password_credentials').selectAll().where('user_id', '=', id).executeTakeFirstOrThrow();
    expect(Number(row.pepper_version)).toBe(2);
  });

  it('missing pepper for the hash version fails closed', async () => {
    const { ctx, id, email, ip } = await setup({ password: { pepper: 'n'.repeat(32), version: 2 } });
    await withPassword(ctx, id, PW, { password: { pepper: 'o'.repeat(32), version: 1 }, bcryptRounds: 4 });
    expect(await passwordLogin(ctx, { email, password: PW, ip })).toEqual({ refused: 'invalid' });
  });

  it('no pepper configured → disabled', async () => {
    const { ctx, email, ip } = await setup({ password: undefined });
    expect(await passwordLogin(ctx, { email, password: PW, ip })).toEqual({ refused: 'disabled' });
  });
});

describe('setPassword / changePassword', () => {
  it('setPassword works once, checks policy, revokes other sessions, keeps the current one', async () => {
    const { ctx, id } = await setup();
    const cur = await createSession(ctx, id);
    const other = await createSession(ctx, id);
    const keep = (await getSessionUser(ctx, cur.cookieValue))!.sessionId;
    await expect(setPassword(ctx, { userId: id }, { password: 'short', keepSessionId: keep })).rejects.toThrow(/at least 12/);
    await setPassword(ctx, { userId: id }, { password: PW, keepSessionId: keep });
    expect(await getSessionUser(ctx, cur.cookieValue)).not.toBeNull();
    expect(await getSessionUser(ctx, other.cookieValue)).toBeNull();
    await expect(setPassword(ctx, { userId: id }, { password: PW, keepSessionId: keep })).rejects.toThrow(/already/);
    expect(await audits(ctx, 'password.set')).toHaveLength(1);
  });

  it('setPassword refuses API tokens', async () => {
    const { ctx, id } = await setup();
    await expect(setPassword(ctx, { userId: id, tokenId: 't' }, { password: PW, keepSessionId: 'x' })).rejects.toThrow(/not allowed/);
  });

  it('changePassword needs the current password and revokes other sessions', async () => {
    const { ctx, id, email, ip } = await setup();
    await withPassword(ctx, id);
    const cur = await createSession(ctx, id);
    const other = await createSession(ctx, id);
    const keep = (await getSessionUser(ctx, cur.cookieValue))!.sessionId;
    await expect(changePassword(ctx, { userId: id }, { current: 'wrong wrong wrong', next: 'new password 2026 x', keepSessionId: keep })).rejects.toThrow(/Current password is incorrect/);
    await changePassword(ctx, { userId: id }, { current: PW, next: 'new password 2026 x', keepSessionId: keep });
    expect(await getSessionUser(ctx, other.cookieValue)).toBeNull();
    expect(await getSessionUser(ctx, cur.cookieValue)).not.toBeNull();
    expect(await passwordLogin(ctx, { email, password: 'new password 2026 x', ip })).toEqual({ userId: id });
    expect(await audits(ctx, 'password.changed')).toHaveLength(1);
  });
});

describe('reset links vs new passwords', () => {
  it('setting or changing a password kills outstanding reset links', async () => {
    const { ctx, id } = await setup();
    const { adminResetLink, resetPassword } = await import('@/auth/password-reset');
    await seed(ctx.db).user('boss', { admin: true });
    const s = await createSession(ctx, id);
    const sid = (await getSessionUser(ctx, s.cookieValue))!.sessionId;
    const link1 = (await adminResetLink(ctx, { userId: 'boss' }, id)).split('/reset/')[1];
    await setPassword(ctx, { userId: id }, { password: PW, keepSessionId: sid });
    await expect(resetPassword(ctx, { token: link1, password: 'another fine phrase 9' })).rejects.toThrow(/not valid/);
    const link2 = (await adminResetLink(ctx, { userId: 'boss' }, id)).split('/reset/')[1];
    await changePassword(ctx, { userId: id }, { current: PW, next: 'brand new phrase 77', keepSessionId: sid });
    await expect(resetPassword(ctx, { token: link2, password: 'another fine phrase 9' })).rejects.toThrow(/not valid/);
  });
});

describe('passwordStatus', async () => {
  const { passwordStatus } = await import('@/auth/password-login');
  it('reports whether a password is set and when the email was verified', async () => {
    const { ctx, id } = await setup();
    expect(await passwordStatus(ctx, { userId: id })).toEqual({ hasPassword: false, emailVerifiedAt: null });
    await withPassword(ctx, id);
    await ctx.db.updateTable('users').set({ email_verified_at: '2026-11-18T00:00:00.000Z' }).where('id', '=', id).execute();
    expect(await passwordStatus(ctx, { userId: id })).toEqual({ hasPassword: true, emailVerifiedAt: '2026-11-18T00:00:00.000Z' });
  });
});

describe('review fixes', () => {
  it('I1: a changed pepper under the same version fails closed with an operator error, not just "wrong password"', async () => {
    const { ctx, id, email, ip } = await setup();
    await withPassword(ctx, id);
    expect(await passwordLogin(ctx, { email, password: PW, ip })).toEqual({ userId: id }); // records the pepper fingerprint
    const errors: string[] = [];
    const swapped = { ...ctx, config: { ...ctx.config, password: { pepper: 'z'.repeat(32), version: 1 } }, log: { ...ctx.log, error: (_o: unknown, m: string) => errors.push(m), warn: () => {} } } as unknown as Ctx;
    expect(await passwordLogin(swapped, { email, password: PW, ip: `${ip}7` })).toEqual({ refused: 'invalid' });
    expect(errors.join()).toMatch(/PASSWORD_PEPPER does not match/);
  });

  it('I2: setting a password needs a recent sign-in (session younger than 10 minutes)', async () => {
    const { ctx, id } = await setup();
    const s = await createSession(ctx, id);
    const sid = (await getSessionUser(ctx, s.cookieValue))!.sessionId;
    await ctx.db.updateTable('sessions').set({ created_at: new Date(Date.now() - 11 * 60e3).toISOString() }).where('id', '=', sid).execute();
    await expect(setPassword(ctx, { userId: id }, { password: PW, keepSessionId: sid })).rejects.toThrow(/sign in again/);
  });
});
