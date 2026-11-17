import { redirect } from 'next/navigation';
import { projectPath } from '@/domain/locate';
import { getProject } from '@/domain/projects';
import { getCtx } from '@/runtime';
import { currentActor, orNotFound, requireUser } from '@/web/session';

/** Old id-based link → readable URL (after the same access check). */
export default async function LegacyProjectPage({ params }: PageProps<'/p/[projectId]'>) {
  const { projectId } = await params;
  const user = await requireUser(`/p/${projectId}`);
  const p = await orNotFound(getProject(await getCtx(), currentActor(user), projectId));
  redirect(projectPath(p.entity_slug, p.slug));
}
