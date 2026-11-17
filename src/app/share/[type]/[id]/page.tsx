import { notFound, redirect } from 'next/navigation';
import { projectPath } from '@/domain/locate';
import { getProject } from '@/domain/projects';
import { getCtx } from '@/runtime';
import { redirectLegacyArtifact } from '@/web/legacy';
import { currentActor, orNotFound, requireUser } from '@/web/session';

export default async function LegacySharePage({ params }: PageProps<'/share/[type]/[id]'>) {
  const { type, id } = await params;
  if (type === 'artifact') return redirectLegacyArtifact(id, '/share', {});
  if (type !== 'project') notFound();
  const user = await requireUser(`/share/project/${id}`);
  const p = await orNotFound(getProject(await getCtx(), currentActor(user), id));
  redirect(`${projectPath(p.entity_slug, p.slug)}/share`);
}
