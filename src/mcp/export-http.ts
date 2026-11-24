import { authenticateBearer } from '@/auth/tokens';
import { clientIp } from '@/auth/client-ip';
import { gitExport } from '@/content/git-export';
import type { Ctx } from '@/domain/ctx';
import { DomainError } from '@/domain/errors';
import { limitsFor, tooMany } from '@/ops/rate-limit';

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });

/**
 * `GET /api/artifacts/<artifact_id>/git-export`: the artifact's history as a `git fast-import` stream
 * (src/content/git-export.ts), for `ag export`. Same API tokens and per-token rate limit as /mcp (no cookies).
 * Missing, deleted and hidden artifacts are all 404.
 */
export async function handleGitExport(ctx: Ctx, req: Request, artifactId: string): Promise<Response> {
  const limits = limitsFor(ctx);
  const ip = clientIp(req.headers, ctx.config.clientIpHeader);
  const blocked = ip ? await limits.mcpAuthFailPerIp.check(ip) : 0;
  if (blocked) return tooMany(blocked);
  const actor = await authenticateBearer(ctx, req.headers.get('authorization'), ip ?? undefined);
  if (!actor) {
    if (ip) await limits.mcpAuthFailPerIp.hit(ip);
    return json(401, { error: 'unauthorized' }, { 'www-authenticate': 'Bearer realm="artifactgate"' });
  }
  const perToken = await limits.mcpPerToken.hit(actor.tokenId ?? actor.userId);
  if (!perToken.ok) return tooMany(perToken.retryAfterSec);
  try {
    const { versions, stream } = await gitExport(ctx, actor, artifactId);
    return new Response(stream, {
      headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-artifactgate-versions': String(versions) },
    });
  } catch (e) {
    if (e instanceof DomainError) return json(e.code === 'not_found' || e.code === 'forbidden' ? 404 : 400, { error: e.code === 'forbidden' ? 'not_found: artifact not found' : `${e.code}: ${e.message}` });
    throw e;
  }
}
