import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import net from 'node:net';
import os from 'node:os';
import { NextRequest } from 'next/server';
import { loadConfig } from '@/config';
import type { Ctx } from '@/domain/ctx';
import { getSessionUser } from '@/auth/sessions';
import { exposedOn, forgetExposure, singleUserSignIn } from '@/auth/single-user';
import { testCtx } from '../helpers/seed';

const runtime = vi.hoisted(() => ({ ctx: undefined as unknown }));
vi.mock('@/runtime', () => ({ getCtx: async () => runtime.ctx }));

let ctx: Ctx;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx({ singleUserEmail: 'me@local.test' }));
  forgetExposure();
});
afterEach(async () => cleanup());

const notExposed = async () => null;

describe('single-user mode', () => {
  it('config: only with a loopback APP_URL and no proxy', () => {
    const base = { CONTENT_DOMAIN: 'c.localhost', APP_SECRET: 'x'.repeat(32), DB_DIALECT: 'sqlite', DATABASE_URL: 'file:x.db', STORAGE_PATH: './b', SINGLE_USER_EMAIL: ' Me@Local.test ' };
    for (const url of ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://[::1]:3000']) expect(loadConfig({ ...base, APP_URL: url }).singleUserEmail).toBe('me@local.test');
    expect(() => loadConfig({ ...base, APP_URL: 'https://ag.example.com' })).toThrow(/only for a server on this machine .*not ag\.example\.com/);
    expect(() => loadConfig({ ...base, APP_URL: 'http://localhost:3000', CLIENT_IP_HEADER: 'x-real-ip' })).toThrow(/not behind a proxy/);
    expect(() => loadConfig({ ...base, APP_URL: 'http://localhost:3000', SINGLE_USER_EMAIL: 'nope' })).toThrow(/SINGLE_USER_EMAIL: an email/);
    expect(loadConfig({ ...base, APP_URL: 'http://localhost:3000', SINGLE_USER_EMAIL: '' }).singleUserEmail).toBeUndefined();
  });

  it('signs in the local account (created as instance admin) only at APP_URL\'s host and only when not exposed', async () => {
    const r = await singleUserSignIn(ctx, 'localhost:3000', notExposed);
    expect('cookieValue' in r).toBe(true);
    const user = await getSessionUser(ctx, (r as { cookieValue: string }).cookieValue);
    const row = await ctx.db.selectFrom('users').select(['email', 'is_instance_admin']).where('id', '=', user!.userId).executeTakeFirstOrThrow();
    expect(row).toEqual({ email: 'me@local.test', is_instance_admin: 1 });
    // A second sign-in reuses the account.
    await singleUserSignIn(ctx, 'localhost:3000', notExposed);
    expect(await ctx.db.selectFrom('users').select('id').where('email', '=', 'me@local.test').execute()).toHaveLength(1);

    // DNS rebinding: a website pointed at 127.0.0.1 still sends its own name.
    expect(await singleUserSignIn(ctx, 'evil.example:3000', notExposed)).toEqual({ refused: 'single_user_host' });
    expect(await singleUserSignIn(ctx, null, notExposed)).toEqual({ refused: 'single_user_host' });
    expect(await singleUserSignIn(ctx, 'localhost:3000', async () => '192.168.1.20')).toEqual({ refused: 'single_user_exposed' });
    // docker run -p 8080:3000 (APP_URL :8080, PORT 3000): nothing answers on 8080 inside, the server does on 3000.
    const onlyOn = (open: number) => async (p: number) => (p === open ? '172.17.0.2' : null);
    expect(await singleUserSignIn(ctx, 'localhost:3000', onlyOn(8080), '8080')).toEqual({ refused: 'single_user_exposed' });
    expect('cookieValue' in await singleUserSignIn(ctx, 'localhost:3000', onlyOn(8080))).toBe(true); // a stale PORT? not probed without it
    await ctx.db.updateTable('users').set({ status: 'deactivated' }).where('email', '=', 'me@local.test').execute();
    expect(await singleUserSignIn(ctx, 'localhost:3000', notExposed)).toEqual({ refused: 'single_user_inactive' });
  });

  it('exposedOn finds a port open on this machine\'s other addresses, and not one bound to 127.0.0.1', async () => {
    const external = Object.values(os.networkInterfaces()).flat().filter((i) => i && !i.internal && i.family === 'IPv4').map((i) => i!.address);
    const listen = (host: string) => new Promise<net.Server>((r) => { const s = net.createServer(); s.listen(0, host, () => r(s)); });
    const port = (s: net.Server) => (s.address() as net.AddressInfo).port;
    const local = await listen('127.0.0.1');
    const all = await listen('0.0.0.0');
    try {
      expect(await exposedOn(port(local), external)).toBeNull();
      forgetExposure();
      if (external.length) expect(await exposedOn(port(all), external)).toBe(external[0]);
      // Cached per port for a minute: no second round of connections.
      let calls = 0;
      forgetExposure();
      const counting = async () => { calls++; return false; };
      await exposedOn(4242, ['10.0.0.1'], counting);
      await exposedOn(4242, ['10.0.0.1'], counting);
      expect(calls).toBe(1);
    } finally {
      local.close();
      all.close();
    }
  });

  it('the /login/local route sets a session cookie and redirects; a refusal goes back to /login with the reason', async () => {
    const { GET } = await import('@/app/login/local/route');
    // Port 1: nothing listens there on any address, so the exposure check passes for real (no stub).
    vi.stubEnv('PORT', '1'); // the server's own port, also probed (a PORT from the shell may be open here)
    runtime.ctx = { ...ctx, config: { ...ctx.config, appUrl: 'http://localhost:1' } };
    const ok = await GET(new NextRequest('http://localhost:1/login/local?returnTo=/e/acme', { headers: { host: 'localhost:1' } }));
    expect(ok.status).toBe(303);
    expect(ok.headers.get('location')).toBe('http://localhost:1/e/acme');
    expect(ok.headers.get('set-cookie')).toMatch(/^ag_session=.+; .*HttpOnly/i);
    const bad = await GET(new NextRequest('http://localhost:1/login/local', { headers: { host: 'attacker.test:1' } }));
    expect(bad.headers.get('location')).toBe('http://localhost:1/login?error=single_user_host');
    expect(bad.headers.get('set-cookie')).toBeNull();
    // Off: the route is just a way back to the sign-in page.
    runtime.ctx = { ...ctx, config: { ...ctx.config, singleUserEmail: undefined } };
    expect((await GET(new NextRequest('http://localhost:3000/login/local', { headers: { host: 'localhost:3000' } }))).headers.get('location')).toBe('http://localhost:3000/login');
    vi.unstubAllEnvs();
  });
});
