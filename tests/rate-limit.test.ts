import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { createApiToken } from '@/auth/tokens';
import { handleMcp } from '@/mcp/http';
import { LIMITS, limitsFor, rateLimiter } from '@/ops/rate-limit';
import { seed, testCtx } from './helpers/seed';

describe('rateLimiter', () => {
  it('allows max hits per window, then refuses with the seconds until the oldest hit expires', () => {
    const l = rateLimiter({ windowMs: 60_000, max: 3 });
    const t0 = 1_000_000;
    expect([l.hit('k', t0), l.hit('k', t0 + 1000), l.hit('k', t0 + 2000)].every((r) => r.ok)).toBe(true);
    expect(l.hit('k', t0 + 3000)).toEqual({ ok: false, retryAfterSec: 57 });
    expect(l.hit('other', t0 + 3000).ok).toBe(true);
    expect(l.hit('k', t0 + 60_001).ok).toBe(true); // first hit left the window
  });

  it('count() reports hits inside the window', () => {
    const l = rateLimiter({ windowMs: 1000, max: 5 });
    l.hit('k', 0);
    l.hit('k', 500);
    expect(l.count('k', 600)).toBe(2);
    expect(l.count('k', 1200)).toBe(1);
  });

  it('check() looks without counting', () => {
    const l = rateLimiter({ windowMs: 1000, max: 1 });
    expect(l.check('k', 0)).toBe(0);
    l.hit('k', 0);
    expect(l.check('k', 10)).toBe(1);
    expect(l.check('k', 1001)).toBe(0);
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
    expect(res.filter((r) => r.status === 401)).toHaveLength(LIMITS.mcpAuthFailPerIp.max - 1);
    expect(limitsFor(ctx).mcpAuthFailPerIp.count('203.0.113.9')).toBe(LIMITS.mcpAuthFailPerIp.max);
  });

  it('many concurrent valid calls from one clean IP are never refused by the bad-token limit', async () => {
    const { token } = await createApiToken(ctx, { userId: 'm' }, { name: 't', scope: 'write' });
    const res = await Promise.all(Array.from({ length: LIMITS.mcpAuthFailPerIp.max + 5 }, () => rpc(token, 'list_entities', {})));
    expect(res.every((r) => r.status === 200)).toBe(true);
    expect(limitsFor(ctx).mcpAuthFailPerIp.count('203.0.113.9')).toBe(0);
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
    expect(limitsFor(ctx).mcpAuthFailPerIp.count('203.0.113.9')).toBe(0);
    expect((await rpc('ag_bad', 'list_entities', {})).status).toBe(401);
  });

  it('limits calls per token', async () => {
    const { token } = await createApiToken(ctx, { userId: 'm' }, { name: 't', scope: 'write' });
    for (let i = 0; i < LIMITS.mcpPerToken.max; i++) limitsFor(ctx).mcpPerToken.hit((await ctx.db.selectFrom('api_tokens').select('id').executeTakeFirstOrThrow()).id);
    const res = await rpc(token, 'list_entities', {});
    expect(res.status).toBe(429);
  });

  it('limits publishes per user as a tool error', async () => {
    const { token } = await createApiToken(ctx, { userId: 'm' }, { name: 't', scope: 'write' });
    for (let i = 0; i < LIMITS.publishPerUser.max; i++) limitsFor(ctx).publishPerUser.hit('m');
    const res = await rpc(token, 'publish_artifact', { entity: 'acme', title: 'x', kind: 'markdown', content: '# x' });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0].text).toMatch(/^rate_limited:/);
  });

  it('keeps state per server context (fresh context, fresh limits)', async () => {
    limitsFor(ctx).publishPerUser.hit('m');
    const other = await testCtx();
    try {
      expect(limitsFor(other.ctx).publishPerUser.check('m')).toBe(0);
    } finally {
      await other.cleanup();
    }
  });
});
