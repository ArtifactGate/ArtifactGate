import { contentDisposition } from '@/content/disposition';
import { downloadVersion } from '@/domain/artifacts';
import { limitsFor } from '@/ops/rate-limit';
import { DomainError } from '@/domain/errors';
import { artifactIdBySlug, artifactPath } from '@/domain/locate';
import { getCtx } from '@/runtime';
import { currentActor, requireUser } from '@/web/session';

/** `?v=N` (latest by default): the version as its single file, or a ZIP of all its files. Session only, viewer+. */
export async function GET(req: Request, { params }: { params: Promise<{ entity: string; artifact: string }> }): Promise<Response> {
  const { entity, artifact } = await params;
  const v = new URL(req.url).searchParams.get('v');
  const user = await requireUser(`${artifactPath(entity, artifact)}${v ? `?v=${encodeURIComponent(v)}` : ''}`);
  const ctx = await getCtx();
  const notFound = () => new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  if (v !== null && !/^[1-9]\d{0,8}$/.test(v)) return notFound(); // not "the latest" by accident
  const limited = await limitsFor(ctx).downloadPerUser.hit(user.userId);
  if (!limited.ok) {
    return new Response(`Too many downloads. Try again in ${limited.retryAfterSec} seconds.`, {
      status: 429, headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': String(limited.retryAfterSec) },
    });
  }
  try {
    const id = await artifactIdBySlug(ctx, entity, artifact);
    const f = await downloadVersion(ctx, currentActor(user), { artifactId: id, version: v ? Number(v) : undefined });
    return new Response(f.bytes as BodyInit, {
      headers: {
        'content-type': f.contentType,
        'content-disposition': contentDisposition(f.filename),
        'x-content-type-options': 'nosniff',
        // Served from the app origin: should a browser ever render it inline (HTML, SVG), it runs nothing there.
        'content-security-policy': "sandbox; default-src 'none'",
        'cache-control': 'private, no-store',
      },
    });
  } catch (e) {
    if (e instanceof DomainError) return notFound();
    throw e;
  }
}
