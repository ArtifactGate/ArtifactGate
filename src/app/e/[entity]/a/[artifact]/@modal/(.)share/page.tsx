import { artifactIdBySlug, artifactPath } from '@/domain/locate';
import { getCtx } from '@/runtime';
import { orNotFound, requireUser } from '@/web/session';
import { ShareDialog } from '@/web/share/share-dialog';

/** Share opened from the artifact page: a dialog over it. A direct load of /share renders the full page instead. */
export default async function ArtifactShareDialog({ params, searchParams }: PageProps<'/e/[entity]/a/[artifact]/share'>) {
  const { entity, artifact } = await params;
  const v = (await searchParams).v;
  const version = typeof v === 'string' && /^\d+$/.test(v) ? `?v=${v}` : '';
  const user = await requireUser(`${artifactPath(entity, artifact)}/share`);
  const ctx = await getCtx();
  const id = await orNotFound(artifactIdBySlug(ctx, entity, artifact));
  return <ShareDialog target={{ type: 'artifact', id }} user={user} link={`${ctx.config.appUrl}${artifactPath(entity, artifact)}${version}`} />;
}
