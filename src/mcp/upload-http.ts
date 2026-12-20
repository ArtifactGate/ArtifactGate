import { authenticateBearer } from '@/auth/tokens';
import { clientIp } from '@/auth/client-ip';
import type { Ctx } from '@/domain/ctx';
import { DomainError } from '@/domain/errors';
import { putUploadFile, uploadFileLimit } from '@/domain/uploads';
import { limitsFor, tooMany } from '@/ops/rate-limit';
import { readCapped } from '@/lib/read-capped';
import { bigBodySlot } from './http';

const STATUS: Record<string, number> = { not_found: 404, forbidden: 403, invalid_input: 400, conflict: 409, rate_limited: 429 };
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });

/**
 * `PUT /api/uploads/<upload_id>/files/<sha256>`: the raw bytes of one file of a staged upload. Same API tokens and
 * per-token rate limit as /mcp (no cookies); the body is capped at the declared size before it is read in full.
 */
export async function handleUploadPut(ctx: Ctx, req: Request, uploadId: string, sha256: string): Promise<Response> {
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
  const slot = bigBodySlot(ctx, actor.userId); // shared with /mcp: bounds the memory one user's bodies hold here
  try {
    const limit = await uploadFileLimit(ctx, actor, uploadId, sha256);
    const body = await readCapped(req, limit, slot);
    if (body === 'busy') return tooMany(1);
    if (!body) return json(413, { error: `body is larger than the declared ${limit} bytes` });
    return json(200, await putUploadFile(ctx, actor, { uploadId, sha256, bytes: new Uint8Array(body) }));
  } catch (e) {
    if (e instanceof DomainError) return json(STATUS[e.code] ?? 400, { error: e.message });
    throw e;
  } finally {
    slot.release();
  }
}
