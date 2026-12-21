import { projectIdBySlug, projectPath } from '@/domain/locate';
import { getCtx } from '@/runtime';
import { orNotFound, requireUser } from '@/web/session';
import { ShareDialog } from '@/web/share/share-dialog';

/** Share opened from the project page: a dialog over it. A direct load of /share renders the full page instead. */
export default async function ProjectShareDialog({ params }: PageProps<'/e/[entity]/p/[project]/share'>) {
  const { entity, project } = await params;
  const user = await requireUser(`${projectPath(entity, project)}/share`);
  const ctx = await getCtx();
  const id = await orNotFound(projectIdBySlug(ctx, entity, project));
  return <ShareDialog target={{ type: 'project', id }} user={user} link={`${ctx.config.appUrl}${projectPath(entity, project)}`} />;
}
