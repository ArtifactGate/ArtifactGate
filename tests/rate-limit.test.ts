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

  it('undo() takes back one reserved hit', () => {
    const l = rateLimiter({ windowMs: 1000, max: 1 });
    l.hit('k', 5);
    l.undo('k', 5);
    expect(l.check('k', 6)).toBe(0);
    l.undo('k', 5); // nothing left to take back: no-op
    expect(l.hit('k', 7).ok).toBe(true);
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

  it('a concurrent burst of bad tokens cannot overshoot the per-IP cap', async () => {
    const res = await Promise.all(Array.from({ length: LIMITS.mcpAuthFailPerIp.max * 3 }, () => rpc('ag_bad', 'list_entities', {})));
    expect(res.filter((r) => r.status === 401)).toHaveLength(LIMITS.mcpAuthFailPerIp.max);
    expect(res.filter((r) => r.status === 429)).toHaveLength(LIMITS.mcpAuthFailPerIp.max * 2);
  });

  it('valid tokens do not use up the bad-token budget', async () => {
    const { token } = await createApiToken(ctx, { userId: 'm' }, { name: 't', scope: 'write' });
    for (let i = 0; i < LIMITS.mcpAuthFailPerIp.max + 5; i++) expect((await rpc(token, 'list_entities', {})).status).toBe(200);
    expect(limitsFor(ctx).mcpAuthFailPerIp.check('203.0.113.9')).toBe(0);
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
