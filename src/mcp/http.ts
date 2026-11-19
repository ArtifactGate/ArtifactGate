import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { clientIp } from '@/auth/client-ip';
import { authenticateBearer } from '@/auth/tokens';
import { limitsFor, tooMany } from '@/ops/rate-limit';
import type { Ctx } from '@/domain/ctx';
import { buildMcpServer } from './server';

const json = (status: number, body: object, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

/** Reads the body but stops at `limit` bytes. Returns null when it's over. */
async function readCapped(req: Request, limit: number): Promise<Buffer | null> {
  if (Number(req.headers.get('content-length') ?? 0) > limit) return null;
  if (!req.body) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = req.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** Stateless Streamable HTTP: authenticate, cap the body, build a per-request server, answer. */
export async function handleMcp(ctx: Ctx, req: Request): Promise<Response> {
  const limits = limitsFor(ctx);
  const ip = clientIp(req.headers, ctx.config.clientIpHeader); // null without a trusted proxy header: no per-IP limit
  const blocked = ip ? limits.mcpAuthFailPerIp.check(ip) : 0;
  // Checked before the token lookup, so a blocked IP no longer reaches the database. ponytail: check and count straddle that
  // lookup, so a burst of concurrent bad tokens can overshoot by about one burst; tokens are 256-bit, so this only caps load.
  if (blocked) return tooMany(blocked);
  const actor = await authenticateBearer(ctx, req.headers.get('authorization'), ip ?? undefined);
  if (!actor) {
    if (ip) limits.mcpAuthFailPerIp.hit(ip);
    return json(401, { error: 'unauthorized' }, { 'www-authenticate': 'Bearer realm="artifactgate"' });
  }
  const perToken = limits.mcpPerToken.hit(actor.tokenId ?? actor.userId);
  if (!perToken.ok) return tooMany(perToken.retryAfterSec);

  // Uploads arrive base64 inside JSON: allow 4/3 of the file cap plus 1 MiB of envelope, never more.
  const limit = Math.ceil((ctx.config.maxUploadBytes * 4) / 3) + 1_048_576;
  let forward = req;
  if (req.method === 'POST') {
    const body = await readCapped(req, limit);
    if (!body) return json(413, { error: 'request body too large' });
    forward = new Request(req.url, { method: req.method, headers: req.headers, body: new Uint8Array(body) });
  }
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await buildMcpServer(ctx, actor).connect(transport);
  return transport.handleRequest(forward);
}
