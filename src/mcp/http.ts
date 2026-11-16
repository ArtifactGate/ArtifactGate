import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { authenticateBearer } from '@/auth/tokens';
import type { Ctx } from '@/domain/ctx';
import { buildMcpServer } from './server';

/** Stateless Streamable HTTP: authenticate, build a per-request server, answer. */
export async function handleMcp(ctx: Ctx, req: Request): Promise<Response> {
  // ponytail: client IP not recorded until trusted-proxy handling lands (Phase 7, auth-hardening.md).
  const actor = await authenticateBearer(ctx, req.headers.get('authorization'));
  if (!actor) {
    return new Response(JSON.stringify({ error: 'unauthorized' }), {
      status: 401,
      headers: { 'content-type': 'application/json', 'www-authenticate': 'Bearer realm="artifactgate"' },
    });
  }
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await buildMcpServer(ctx, actor).connect(transport);
  return transport.handleRequest(req);
}
