import { artifactTitle } from '@/web/titles';
import { artifactIdBySlug, artifactPath } from '@/domain/locate';
import { getCtx } from '@/runtime';
import { orNotFound, requireUser } from '@/web/session';
import { SharePage } from '@/web/share/share-page';

export async function generateMetadata({ params }: PageProps<'/e/[entity]/a/[artifact]/share'>) {
  const { entity, artifact } = await params;
  return artifactTitle(entity, artifact, 'Share · ');
}

export default async function ArtifactSharePage({ params }: PageProps<'/e/[entity]/a/[artifact]/share'>) {
  const { entity, artifact } = await params;
  const user = await requireUser(`${artifactPath(entity, artifact)}/share`);
  const id = await orNotFound(artifactIdBySlug(await getCtx(), entity, artifact));
  return <SharePage type="artifact" id={id} user={user} />;
}
