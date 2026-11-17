import type { Metadata } from 'next';
import { artifactIdBySlug, artifactPath } from '@/domain/locate';
import { getCtx } from '@/runtime';
import { orNotFound, requireUser } from '@/web/session';
import { SharePage } from '@/web/share-page';

export const metadata: Metadata = { title: 'Sharing' };

export default async function ArtifactSharePage({ params }: PageProps<'/e/[entity]/a/[artifact]/share'>) {
  const { entity, artifact } = await params;
  const user = await requireUser(`${artifactPath(entity, artifact)}/share`);
  const id = await orNotFound(artifactIdBySlug(await getCtx(), entity, artifact));
  return <SharePage type="artifact" id={id} user={user} />;
}
