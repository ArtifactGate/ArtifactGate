import { downloadVersion } from '@/domain/artifacts';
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
  try {
    const id = await artifactIdBySlug(ctx, entity, artifact);
    const f = await downloadVersion(ctx, currentActor(user), { artifactId: id, version: v && /^\d+$/.test(v) ? Number(v) : undefined });
    return new Response(f.bytes as BodyInit, {
      headers: {
        'content-type': f.contentType,
        'content-disposition': `attachment; filename="${f.filename}"`, // slug + number + extension: no quotes or control chars
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, no-store',
      },
    });
  } catch (e) {
    if (e instanceof DomainError) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    throw e;
  }
}
