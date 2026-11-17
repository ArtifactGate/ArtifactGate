import type { Metadata } from 'next';
import { projectIdBySlug, projectPath } from '@/domain/locate';
import { getCtx } from '@/runtime';
import { orNotFound, requireUser } from '@/web/session';
import { SharePage } from '@/web/share-page';

export const metadata: Metadata = { title: 'Sharing' };

export default async function ProjectSharePage({ params }: PageProps<'/e/[entity]/p/[project]/share'>) {
  const { entity, project } = await params;
  const user = await requireUser(`${projectPath(entity, project)}/share`);
  const id = await orNotFound(projectIdBySlug(await getCtx(), entity, project));
  return <SharePage type="project" id={id} user={user} />;
}
