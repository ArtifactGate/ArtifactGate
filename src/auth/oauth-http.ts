import { clientIp } from './client-ip';
import { readCapped } from '@/lib/read-capped';
import type { Ctx } from '@/domain/ctx';
import { limitsFor } from '@/ops/rate-limit';
import { authorizationServerMetadata, OAuthError, protectedResourceMetadata, registerClient, tokenRequest } from './oauth';

/** Discovery, registration and token endpoints are called by MCP clients, some of them in a browser: open CORS, no cookies. */
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type, authorization, mcp-protocol-version' };
const json = (status: number, body: unknown, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...CORS, ...extra } });
const MAX_BODY = 16 * 1024;

export const preflight = () => new Response(null, { status: 204, headers: { ...CORS, 'access-control-max-age': '86400' } });
export const resourceMetadataResponse = (ctx: Ctx) => json(200, protectedResourceMetadata(ctx), { 'cache-control': 'public, max-age=3600' });
export const serverMetadataResponse = (ctx: Ctx) => json(200, authorizationServerMetadata(ctx), { 'cache-control': 'public, max-age=3600' });

async function readBody(req: Request): Promise<Record<string, unknown> | null> {
  const raw = await readCapped(req, MAX_BODY); // streamed: a chunked body is never buffered past the cap
  if (!raw) return null;
  const text = raw.toString('utf8');
  if ((req.headers.get('content-type') ?? '').includes('application/json')) {
    try { const v = JSON.parse(text); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; }
  }
  return Object.fromEntries(new URLSearchParams(text));
}

/** IPv6 clients get a /64 each (one host usually owns the whole prefix). */
export const ipBucket = (ip: string) => (ip.includes(':') ? ip.replace(/^\[|\]$/g, '').split(':').slice(0, 4).join(':') : ip);

async function limited(ctx: Ctx, req: Request, which: 'oauthRegisterPerIp' | 'oauthTokenPerIp'): Promise<Response | null> {
  const limits = limitsFor(ctx);
  const ip = clientIp(req.headers, ctx.config.clientIpHeader);
  const tooMany = (s: number) => json(429, { error: 'slow_down', error_description: 'too many requests' }, { 'retry-after': String(s) });
  // Registration is unauthenticated: a server-wide ceiling applies even when no client IP is known.
  if (which === 'oauthRegisterPerIp') {
    const g = await limits.oauthRegisterGlobal.hit('all');
    if (!g.ok) return tooMany(g.retryAfterSec);
  }
  const r = ip ? await limits[which].hit(ipBucket(ip)) : { ok: true as const };
  return r.ok ? null : tooMany(r.retryAfterSec);
}

const fail = (e: unknown) => {
  if (e instanceof OAuthError) return json(e.status, { error: e.error, error_description: e.description });
  throw e;
};

/** POST /oauth/register (RFC 7591): anyone may register a public client; it can do nothing until a user approves it. */
export async function handleRegister(ctx: Ctx, req: Request): Promise<Response> {
  const l = await limited(ctx, req, 'oauthRegisterPerIp');
  if (l) return l;
  const body = await readBody(req);
  if (!body) return json(400, { error: 'invalid_client_metadata', error_description: 'expected a JSON object of at most 16 KB' });
  try {
    return json(201, await registerClient(ctx, body));
  } catch (e) {
    return fail(e);
  }
}

/** POST /oauth/token: authorization_code (PKCE) and refresh_token grants, form or JSON body. */
export async function handleToken(ctx: Ctx, req: Request): Promise<Response> {
  const l = await limited(ctx, req, 'oauthTokenPerIp');
  if (l) return l;
  const body = await readBody(req);
  if (!body) return json(400, { error: 'invalid_request', error_description: 'expected a form body of at most 16 KB' });
  try {
    return json(200, await tokenRequest(ctx, body), { pragma: 'no-cache' });
  } catch (e) {
    return fail(e);
  }
}
