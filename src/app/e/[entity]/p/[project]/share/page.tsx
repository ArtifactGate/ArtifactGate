import { projectTitle } from '@/web/titles';
import { projectIdBySlug, projectPath } from '@/domain/locate';
import { getCtx } from '@/runtime';
import { orNotFound, requireUser } from '@/web/session';
import { SharePage } from '@/web/share/share-page';

export async function generateMetadata({ params }: PageProps<'/e/[entity]/p/[project]/share'>) {
  const { entity, project } = await params;
  return projectTitle(entity, project, 'Share · ');
}

export default async function ProjectSharePage({ params }: PageProps<'/e/[entity]/p/[project]/share'>) {
  const { entity, project } = await params;
  const user = await requireUser(`${projectPath(entity, project)}/share`);
  const id = await orNotFound(projectIdBySlug(await getCtx(), entity, project));
  return <SharePage type="project" id={id} user={user} />;
}
