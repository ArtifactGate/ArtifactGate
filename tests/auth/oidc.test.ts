import { afterEach, describe, expect, it } from 'vitest';
import { testCtx, seed } from '../helpers/seed';
import { startStubIdp } from '../helpers/stub-idp';
import { createIdp, updateIdp } from '@/auth/idps';
import { beginLogin, completeLogin, LoginError, safeReturnTo, warmDiscovery } from '@/auth/oidc';
import type { Ctx } from '@/domain/ctx';

let cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const c of cleanups.reverse()) await c(); cleanups = []; });

const setup = async (stubOpts: Parameters<typeof startStubIdp>[0] = {}, clientSecret = 'shh') => {
  const t = await testCtx(); cleanups.push(t.cleanup);
  const idp = await startStubIdp(stubOpts); cleanups.push(idp.close);
  await seed(t.ctx.db).user('admin', { admin: true });
  const { id } = await createIdp(t.ctx, { userId: 'admin' }, { kind: 'oidc', name: 'Stub', issuer: idp.issuer, clientId: 'ag', clientSecret });
  return { ctx: t.ctx, idp, idpId: id };
};

/** Drives the browser leg: provider authorize endpoint → 302 back to our callback URL. */
const authorize = async (redirectUrl: string) => {
  const res = await fetch(redirectUrl, { redirect: 'manual' });
  expect(res.status).toBe(302);
  return new URL(res.headers.get('location')!);
};

const start = async (ctx: Ctx, idpId: string, returnTo = '/a/b?c=1') => {
  const r = await beginLogin(ctx, { idpId, returnTo });
  const attemptId = r.attemptCookie.match(/^ag_login=([^;]+)/)![1];
  return { ...r, attemptId, callbackUrl: await authorize(r.redirectUrl) };
};

const reason = async (p: Promise<unknown>) => {
  const e = await p.then(() => null, (err: unknown) => err);
  expect(e).toBeInstanceOf(LoginError);
  return (e as LoginError).reason;
};

describe('safeReturnTo', () => {
  it.each([
    ['/x', '/x'], ['/a/b?c=d#e', '/a/b?c=d#e'],
    ['//evil.com', '/'], ['https://evil.com', '/'], ['/\\evil.com', '/'], ['javascript:alert(1)', '/'],
    ['', '/'], [null, '/'], ['/\t/evil.com', '/'], ['x', '/'],
  ])('%j -> %j', (input, out) => expect(safeReturnTo(input)).toBe(out));
});

describe('oidc login', () => {
  it('full flow against stub IdP yields claims', async () => {
    const { ctx, idp, idpId } = await setup();
    const { redirectUrl, attemptCookie, attemptId, callbackUrl } = await start(ctx, idpId);
    const u = new URL(redirectUrl);
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('redirect_uri')).toBe('http://localhost:3000/auth/callback');
    expect(u.searchParams.get('scope')).toBe('openid email profile');
    for (const a of ['HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age=600']) expect(attemptCookie).toContain(a);
    expect(attemptCookie).not.toContain('Secure');
    expect(callbackUrl.origin + callbackUrl.pathname).toBe('http://localhost:3000/auth/callback');

    const r = await completeLogin(ctx, { callbackUrl, attemptId });
    expect(r).toMatchObject({ idpId, returnTo: '/a/b?c=1', claims: { iss: idp.issuer, email: 'dev@example.com', emailVerified: true, name: 'Stub User' } });
    expect(r.claims.sub).toMatch(/^stub-/);
    expect(r.linkUserId).toBeUndefined();
    expect(await ctx.db.selectFrom('login_attempts').selectAll().execute()).toHaveLength(0);
  });

  it('public client (empty secret) works with PKCE only; linkUserId and unsafe returnTo handled', async () => {
    const { ctx, idpId } = await setup({}, '');
    const r0 = await beginLogin(ctx, { idpId, returnTo: '//evil.com', linkUserId: 'admin' });
    const attemptId = r0.attemptCookie.match(/^ag_login=([^;]+)/)![1];
    const r = await completeLogin(ctx, { callbackUrl: await authorize(r0.redirectUrl), attemptId });
    expect(r).toMatchObject({ returnTo: '/', linkUserId: 'admin' });
  });

  it('email_verified must be strictly true', async () => {
    const { ctx, idp, idpId } = await setup();
    idp.setClaims({ email_verified: 'true' });
    const s = await start(ctx, idpId);
    expect((await completeLogin(ctx, s)).claims.emailVerified).toBe(false);
  });

  it('reuses the provider signing keys across logins (no JWKS fetch per login)', async () => {
    const { ctx, idp, idpId } = await setup();
    for (let i = 0; i < 3; i++) {
      const { attemptId, callbackUrl } = await start(ctx, idpId);
      await completeLogin(ctx, { callbackUrl, attemptId });
    }
    expect(idp.hits['/jwks']).toBe(1);
    await updateIdp(ctx, { userId: 'admin' }, idpId, { name: 'Stub (edited)' }); // editing a provider drops its cached keys
    const { attemptId, callbackUrl } = await start(ctx, idpId);
    await completeLogin(ctx, { callbackUrl, attemptId });
    expect(idp.hits['/jwks']).toBe(2);
  });

  it('RFC 9207: an "iss" in the callback that is not the provider\'s -> denied', async () => {
    const { ctx, idpId } = await setup();
    const { attemptId, callbackUrl } = await start(ctx, idpId);
    callbackUrl.searchParams.set('iss', 'https://evil.example.com');
    expect(await reason(completeLogin(ctx, { callbackUrl, attemptId }))).toBe('denied');
  });

  it('state mismatch -> LoginError', async () => {
    const { ctx, idpId } = await setup();
    const s = await start(ctx, idpId);
    s.callbackUrl.searchParams.set('state', 'forged');
    expect(await reason(completeLogin(ctx, s))).toBe('denied');
    // attempt consumed even though the login failed
    expect(await reason(completeLogin(ctx, s))).toBe('expired');
  });

  it('attempt reused -> LoginError', async () => {
    const { ctx, idpId } = await setup();
    const s = await start(ctx, idpId);
    await completeLogin(ctx, s);
    expect(await reason(completeLogin(ctx, s))).toBe('expired');
    expect(await reason(completeLogin(ctx, { ...s, attemptId: 'nope' }))).toBe('expired');
    expect(await reason(completeLogin(ctx, { ...s, attemptId: undefined }))).toBe('expired');
  });

  it('attempt older than 10 min -> LoginError', async () => {
    const { ctx, idpId } = await setup();
    const s = await start(ctx, idpId);
    await ctx.db.updateTable('login_attempts').set({ created_at: new Date(Date.now() - 11 * 60e3).toISOString() }).execute();
    expect(await reason(completeLogin(ctx, s))).toBe('expired');
  });

  it('nonce mismatch -> LoginError', async () => {
    const { ctx, idp, idpId } = await setup();
    idp.setClaims({ nonce: 'other' });
    const s = await start(ctx, idpId);
    expect(await reason(completeLogin(ctx, s))).toBe('denied');
  });

  it('id_token signed by other key -> LoginError', async () => {
    const { ctx, idpId } = await setup({ rogueKey: true });
    const s = await start(ctx, idpId);
    expect(await reason(completeLogin(ctx, s))).toBe('denied');
  });

  it('provider error response (access_denied) -> denied', async () => {
    const { ctx, idpId } = await setup();
    const s = await start(ctx, idpId);
    const cb = new URL('http://localhost:3000/auth/callback');
    cb.searchParams.set('error', 'access_denied');
    cb.searchParams.set('state', s.callbackUrl.searchParams.get('state')!);
    expect(await reason(completeLogin(ctx, { callbackUrl: cb, attemptId: s.attemptId }))).toBe('denied');
  });

  it('disabled, unknown or unreachable IdP -> provider', async () => {
    const { ctx, idp, idpId } = await setup();
    await updateIdp(ctx, { userId: 'admin' }, idpId, { enabled: false });
    expect(await reason(beginLogin(ctx, { idpId, returnTo: '/' }))).toBe('provider');
    expect(await reason(beginLogin(ctx, { idpId: 'missing', returnTo: '/' }))).toBe('provider');
    void idp;
    const { id } = await createIdp(ctx, { userId: 'admin' }, { kind: 'oidc', name: 'Gone', issuer: 'http://127.0.0.1:1', clientId: 'ag', clientSecret: '' });
    expect(await reason(beginLogin(ctx, { idpId: id, returnTo: '/' }))).toBe('provider');
  });

  it('attempt cookie is Secure when APP_URL is https', async () => {
    const { ctx, idpId } = await setup();
    const r = await beginLogin({ ...ctx, config: { ...ctx.config, appUrl: 'https://ag.example.com' } }, { idpId, returnTo: '/' });
    expect(r.attemptCookie).toContain('Secure');
    expect(new URL(r.redirectUrl).searchParams.get('redirect_uri')).toBe('https://ag.example.com/auth/callback');
  });
});

describe('warmDiscovery', () => {
  it('fetches provider metadata once so the first sign-in reuses it', async () => {
    const { ctx, idp, idpId } = await setup();
    await warmDiscovery(ctx);
    expect(idp.hits['/.well-known/openid-configuration']).toBe(1);
    await beginLogin(ctx, { idpId, returnTo: '/' });
    expect(idp.hits['/.well-known/openid-configuration']).toBe(1);
  });

  it('never throws when a provider is down', async () => {
    const { ctx, idp, idpId } = await setup();
    cleanups = cleanups.filter((c) => c !== idp.close); // closed here; a second close would reject
    await idp.close();
    await expect(warmDiscovery(ctx)).resolves.toBeUndefined();
    expect(await reason(beginLogin(ctx, { idpId, returnTo: '/' }))).toBe('provider'); // the failure wasn't cached as success
  });
});
