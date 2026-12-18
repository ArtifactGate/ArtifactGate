import { effectiveRole, requireRole, visibleFolderId, visibleProjectId } from './access';
import type { Actor, Ctx } from './ctx';
import { NotFound } from './errors';
import { artifactPath } from './locate';

const SLUG = /^[a-z0-9][a-z0-9-]{0,127}$/;

/** `q4-plan.md`, `./q4-plan/`, `notes/Q4-Plan.html` → `q4-plan`; null when it can't be a slug. */
function slugFromHref(href: string): string | null {
  let p: string;
  try {
    p = decodeURIComponent(href.split(/[?#]/)[0]);
  } catch {
    return null;
  }
  const last = p.replace(/\/+$/, '').split('/').pop() ?? '';
  const slug = last.replace(/\.(md|markdown|html?)$/i, '').toLowerCase();
  return SLUG.test(slug) ? slug : null;
}

/**
 * A relative link clicked inside an artifact that isn't one of its own files: the sibling artifact in the same
 * project with that slug (any folder of it), as an app path. Hidden, deleted, other-project and missing targets are
 * all NotFound.
 */
export async function resolveArtifactLink(ctx: Ctx, actor: Actor, input: { artifactId: string; href: string }): Promise<string> {
  await requireRole(ctx, actor, { type: 'artifact', id: input.artifactId }, 'viewer');
  const src = await ctx.db.selectFrom('artifacts').select(['entity_id', 'project_id', 'folder_id']).where('id', '=', input.artifactId).where('deleted_at', 'is', null).executeTakeFirst();
  if (!src) throw new NotFound('artifact'); // deleted since the role check
  const slug = slugFromHref(input.href);
  // A project the actor can't see doesn't exist for them: no sibling lookup at all (as listArtifacts on it returns []),
  // unless they see the folder the source sits in (shared on the folder): then siblings they can see resolve.
  const sees = (await visibleProjectId(ctx, actor, src.project_id)) || (await visibleFolderId(ctx, actor, src.folder_id));
  const projectId = sees ? src.project_id : null;
  if (!slug || !projectId) throw new NotFound('artifact');
  // One indexed row instead of the whole project: slugs are unique per entity.
  const sibling = await ctx.db.selectFrom('artifacts').select(['id', 'slug'])
    .where('entity_id', '=', src.entity_id).where('project_id', '=', projectId).where('slug', '=', slug).where('deleted_at', 'is', null)
    .executeTakeFirst();
  if (!sibling || !(await effectiveRole(ctx, actor, { type: 'artifact', id: sibling.id }))) throw new NotFound('artifact');
  const e = await ctx.db.selectFrom('entities').select('slug').where('id', '=', src.entity_id).executeTakeFirstOrThrow();
  return artifactPath(e.slug, sibling.slug);
}
