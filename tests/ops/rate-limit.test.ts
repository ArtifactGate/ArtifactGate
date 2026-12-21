import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { createApiToken } from '@/auth/tokens';
import { handleMcp } from '@/mcp/http';
import { dbRateLimiter, LIMITS, limitsFor, rateLimiter } from '@/ops/rate-limit';
import { seed, testCtx } from '../helpers/seed';

describe.each(['memory', 'database'] as const)('rate limiter (%s store)', (store) => {
  let ctx: Ctx;
  let cleanup: () => Promise<void>;
  beforeEach(async () => { ({ ctx, cleanup } = await testCtx({ rateLimitStore: store })); });
  afterEach(async () => cleanup());
  const make = (o: { windowMs: number; max: number }) => (store === 'memory' ? rateLimiter(o) : dbRateLimiter(ctx, 'test', o));

  it('allows max hits per window, then refuses with the seconds until the oldest hit expires', async () => {
    const l = make({ windowMs: 60_000, max: 3 });
    const t0 = 1_000_000;
    expect((await Promise.all([l.hit('k', t0), l.hit('k', t0 + 1000), l.hit('k', t0 + 2000)])).every((r) => r.ok)).toBe(true);
    expect(await l.hit('k', t0 + 3000)).toEqual({ ok: false, retryAfterSec: 57 });
    expect((await l.hit('other', t0 + 3000)).ok).toBe(true);
    expect((await l.hit('k', t0 + 60_001)).ok).toBe(true); // first hit left the window
  });

  it('count() reports hits inside the window; check() looks without counting; clear and undo', async () => {
    const l = make({ windowMs: 1000, max: 2 });
    await l.hit('k', 0);
    await l.hit('k', 500);
    expect(await l.count('k', 600)).toBe(2);
    expect(await l.count('k', 1200)).toBe(1);
    expect(await l.check('k', 600)).toBe(1);
    expect(await l.check('k', 1001)).toBe(0);
    await l.undo('k');
    expect(await l.count('k', 600)).toBe(1);
    await l.clear('k');
    expect(await l.count('k', 600)).toBe(0);
  });

  it('a concurrent burst never gets more than max through', async () => {
    const l = make({ windowMs: 60_000, max: 5 });
    const r = await Promise.all(Array.from({ length: 30 }, () => l.hit('burst')));
    expect(r.filter((x) => x.ok).length).toBeLessThanOrEqual(5);
    if (store === 'memory') expect(r.filter((x) => x.ok)).toHaveLength(5);
  });

  it('two server processes (contexts on one database) share the database store', async () => {
    if (store === 'memory') return;
    const other = { ...ctx }; // another replica: its own limiter objects, same database
    expect(limitsFor(other)).not.toBe(limitsFor(ctx));
    for (let i = 0; i < LIMITS.publishPerUser.max; i++) await limitsFor(ctx).publishPerUser.hit('u');
    expect((await limitsFor(other).publishPerUser.hit('u')).ok).toBe(false);
  });
});

describe('MCP limits', () => {
  let ctx: Ctx;
  let cleanup: () => Promise<void>;
  beforeEach(async () => {
    ({ ctx, cleanup } = await testCtx({ clientIpHeader: 'x-real-ip' }));
    const s = seed(ctx.db);
    await s.user('m');
    await s.entity('acme', 'm');
    await s.member('acme', 'm');
  });
  afterEach(async () => cleanup());

  const rpc = (token: string, name: string, args: object, ip = '203.0.113.9') => handleMcp(ctx, new Request('http://localhost:3000/mcp', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-real-ip': ip },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  }));

  it('blocks an IP after repeated bad tokens, before touching the database, with Retry-After', async () => {
    for (let i = 0; i < LIMITS.mcpAuthFailPerIp.max; i++) expect((await rpc('ag_bad', 'list_entities', {})).status).toBe(401);
    const res = await rpc('ag_bad', 'list_entities', {});
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await rpc('ag_bad', 'list_entities', {}, '198.51.100.1')).status).toBe(401); // other IPs unaffected
  });

  it('once an IP has sent a bad token, a concurrent burst cannot overshoot the cap', async () => {
    expect((await rpc('ag_bad', 'list_entities', {})).status).toBe(401);
    const res = await Promise.all(Array.from({ length: LIMITS.mcpAuthFailPerIp.max * 3 }, () => rpc('ag_bad', 'list_entities', {})));
    const passed = res.filter((r) => r.status === 401).length;
    // Memory store: exactly up to the cap. Database store: never over it (a burst may be refused a little early).
    if (ctx.config.rateLimitStore === 'memory') expect(passed).toBe(LIMITS.mcpAuthFailPerIp.max - 1);
    else expect(passed).toBeLessThanOrEqual(LIMITS.mcpAuthFailPerIp.max - 1);
    expect(await limitsFor(ctx).mcpAuthFailPerIp.count('203.0.113.9')).toBe(passed + 1); // every bad token that got through is counted
  });

  it('many concurrent valid calls from one clean IP are never refused by the bad-token limit', async () => {
    const { token } = await createApiToken(ctx, { userId: 'm' }, { name: 't', scope: 'write' });
    const res = await Promise.all(Array.from({ length: LIMITS.mcpAuthFailPerIp.max + 5 }, () => rpc(token, 'list_entities', {})));
    expect(res.every((r) => r.status === 200)).toBe(true);
    expect(await limitsFor(ctx).mcpAuthFailPerIp.count('203.0.113.9')).toBe(0);
  });

  it('a token lookup that throws does not use up the budget', async () => {
    const real = ctx.db;
    ctx.db = new Proxy(real, { get: (t, k) => (k === 'selectFrom' ? () => { throw new Error('db down'); } : Reflect.get(t, k)) });
    try {
      const wellFormed = `ag_${'x'.repeat(43)}`; // passes the format check, so the lookup reaches the (failing) database
      for (let i = 0; i < LIMITS.mcpAuthFailPerIp.max + 2; i++) await rpc(wellFormed, 'list_entities', {}).catch(() => null);
    } finally {
      ctx.db = real;
    }
    expect(await limitsFor(ctx).mcpAuthFailPerIp.count('203.0.113.9')).toBe(0);
    expect((await rpc('ag_bad', 'list_entities', {})).status).toBe(401);
  });

  it('limits calls per token', async () => {
    const { token } = await createApiToken(ctx, { userId: 'm' }, { name: 't', scope: 'write' });
    for (let i = 0; i < LIMITS.mcpPerToken.max; i++) await limitsFor(ctx).mcpPerToken.hit((await ctx.db.selectFrom('api_tokens').select('id').executeTakeFirstOrThrow()).id);
    const res = await rpc(token, 'list_entities', {});
    expect(res.status).toBe(429);
  });

  it('limits publishes per user as a tool error', async () => {
    const { token } = await createApiToken(ctx, { userId: 'm' }, { name: 't', scope: 'write' });
    for (let i = 0; i < LIMITS.publishPerUser.max; i++) await limitsFor(ctx).publishPerUser.hit('m');
    const res = await rpc(token, 'publish_artifact', { entity: 'acme', title: 'x', kind: 'markdown', content: '# x' });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0].text).toMatch(/^rate_limited:/);
  });

  it('keeps state per server context (fresh context, fresh limits)', async () => {
    await limitsFor(ctx).publishPerUser.hit('m');
    const other = await testCtx({ rateLimitStore: 'memory' });
    try {
      expect(await limitsFor(other.ctx).publishPerUser.check('m')).toBe(0);
    } finally {
      await other.cleanup();
    }
  });
});
