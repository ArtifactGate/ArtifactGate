import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { clientIp } from '@/auth/client-ip';
import { authenticateBearer } from '@/auth/tokens';
import { LIMITS, limitsFor, tooMany } from '@/ops/rate-limit';
import type { Actor, Ctx } from '@/domain/ctx';
import { buildMcpServer } from './server';
import { readCapped } from '@/lib/read-capped';

const json = (status: number, body: object, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const ENVELOPE = 1_048_576;
/** Per process on purpose: it bounds this process's memory, not a quota (MCP calls are rate-limited per token too). */
export const MAX_BIG_POSTS_PER_USER = 4;
const usersRunning = new WeakMap<Ctx, Map<string, number>>();

/**
 * One user's slot for a body past 1 MiB (`/mcp` and upload PUTs share them): `enter` takes it if one is free,
 * `release` gives it back only if it was taken. Small bodies never call `enter`.
 */
export function bigBodySlot(ctx: Ctx, userId: string) {
  let m = usersRunning.get(ctx);
  if (!m) usersRunning.set(ctx, (m = new Map()));
  const users = m;
  let held = false;
  return {
    bytes: ENVELOPE,
    enter: () => {
      const n = users.get(userId) ?? 0;
      if (n >= MAX_BIG_POSTS_PER_USER) return false;
      users.set(userId, n + 1);
      return (held = true);
    },
    release: () => {
      if (!held) return;
      held = false;
      const n = users.get(userId)! - 1;
      if (n) users.set(userId, n);
      else users.delete(userId);
    },
  };
}

const running = new WeakMap<Ctx, Map<string, number>>();
const inFlight = (ctx: Ctx) => {
  let m = running.get(ctx);
  if (!m) running.set(ctx, (m = new Map()));
  return m;
};
const release = (ctx: Ctx, ip: string) => {
  const m = inFlight(ctx);
  const n = (m.get(ip) ?? 1) - 1;
  if (n > 0) m.set(ip, n);
  else m.delete(ip);
};
/** One admission decision per IP at a time in this process: "count, compare, reserve a slot" can't interleave. */
const queues = new WeakMap<Ctx, Map<string, Promise<unknown>>>();
function serialized<T>(ctx: Ctx, ip: string, f: () => Promise<T>): Promise<T> {
  let q = queues.get(ctx);
  if (!q) queues.set(ctx, (q = new Map()));
  const prev = q.get(ip) ?? Promise.resolve();
  const next = prev.then(f, f);
  const tail = next.catch(() => {});
  q.set(ip, tail);
  void tail.then(() => { if (q.get(ip) === tail) q.delete(ip); });
  return next;
}

/** Stateless Streamable HTTP: authenticate, cap the body, build a per-request server, answer. */
export async function handleMcp(ctx: Ctx, req: Request): Promise<Response> {
  const limits = limitsFor(ctx);
  const ip = clientIp(req.headers, ctx.config.clientIpHeader); // null without a trusted proxy header: no per-IP limit
  // Blocked = `max` bad tokens in the window. Lookups still running count too, but only for an IP that already sent a
  // bad token: a burst can't overshoot the cap, and clean IPs (parallel agents behind one NAT) are never throttled by
  // their own concurrency. ponytail: the very first burst from a clean IP may overshoot once (token lookups are one
  // indexed read; tokens are 256-bit, so this only caps load).
  // The decision and the in-flight reservation happen together (serialized per IP); the slot is released only after a
  // failure has been counted, so the count never dips between the two.
  if (ip) {
    const blocked = await serialized(ctx, ip, async () => {
      const failed = await limits.mcpAuthFailPerIp.count(ip);
      const running = inFlight(ctx).get(ip) ?? 0;
      const b = (await limits.mcpAuthFailPerIp.check(ip)) || (failed > 0 && failed + running >= LIMITS.mcpAuthFailPerIp.max ? 1 : 0);
      if (!b) inFlight(ctx).set(ip, running + 1);
      return b;
    });
    if (blocked) return tooMany(blocked);
  }
  let actor;
  try {
    actor = await authenticateBearer(ctx, req.headers.get('authorization'), ip ?? undefined);
    if (!actor && ip) await limits.mcpAuthFailPerIp.hit(ip);
  } finally {
    if (ip) release(ctx, ip);
  }
  if (!actor) {
    // MCP authorization: the pointer lets clients discover OAuth sign-in (RFC 9728 §5.1).
    return json(401, { error: 'unauthorized' }, { 'www-authenticate': `Bearer realm="artifactgate", resource_metadata="${ctx.config.appUrl}/.well-known/oauth-protected-resource/mcp"` });
  }
  const perToken = await limits.mcpPerToken.hit(actor.tokenId ?? actor.userId);
  if (!perToken.ok) return tooMany(perToken.retryAfterSec);

  // Uploads arrive base64 inside JSON: allow 4/3 of the file cap plus 1 MiB of envelope, never more. A read token
  // can't publish, so it never needs more than the envelope.
  const limit = actor.tokenScope === 'read' ? ENVELOPE : Math.ceil((ctx.config.maxUploadBytes * 4) / 3) + ENVELOPE;
  if (req.method !== 'POST') return answer(ctx, actor, req);
  // A big body is held in memory (several copies while parsed): one user gets MAX_BIG_POSTS_PER_USER of those in flight
  // here. Small calls never take a slot, so parallel agents aren't throttled by their own concurrency.
  const slot = bigBodySlot(ctx, actor.userId);
  try {
    const body = await readCapped(req, limit, slot);
    if (body === 'busy') return tooMany(1);
    if (!body) return json(413, { error: 'request body too large' });
    return await answer(ctx, actor, new Request(req.url, { method: req.method, headers: req.headers, body: new Uint8Array(body) }));
  } finally {
    slot.release();
  }
}

async function answer(ctx: Ctx, actor: Actor, req: Request): Promise<Response> {
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await buildMcpServer(ctx, actor).connect(transport);
  return transport.handleRequest(req);
}
