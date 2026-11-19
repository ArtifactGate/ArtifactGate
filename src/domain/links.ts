import { getArtifact, listArtifacts } from './artifacts';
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
 * project with that slug, as an app path. Hidden, deleted, other-project and missing targets are all NotFound.
 */
export async function resolveArtifactLink(ctx: Ctx, actor: Actor, input: { artifactId: string; href: string }): Promise<string> {
  const { artifact } = await getArtifact(ctx, actor, { artifactId: input.artifactId });
  const slug = slugFromHref(input.href);
  if (!slug || !artifact.project_id) throw new NotFound('artifact');
  const sibling = (await listArtifacts(ctx, actor, { entityId: artifact.entity_id, projectId: artifact.project_id }))
    .find((a) => a.slug === slug);
  if (!sibling) throw new NotFound('artifact');
  const e = await ctx.db.selectFrom('entities').select('slug').where('id', '=', artifact.entity_id).executeTakeFirstOrThrow();
  return artifactPath(e.slug, sibling.slug);
}
