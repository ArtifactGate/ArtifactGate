import type { Ctx } from './ctx';
import { NotFound } from './errors';

/** Readable app paths. Slugs are unique per entity and never change on rename, so these links stay stable. */
export const projectPath = (entitySlug: string, projectSlug: string) => `/e/${entitySlug}/p/${projectSlug}`;
export const artifactPath = (entitySlug: string, artifactSlug: string) => `/e/${entitySlug}/a/${artifactSlug}`;
/** Folder slugs are unique per entity, so the path leaves out the project and parent (never shown to folder-only members). */
export const folderPath = (entitySlug: string, folderSlug: string) => `/e/${entitySlug}/f/${folderSlug}`;

/**
 * Slug → id for URL routing. NOT access-checked: callers must load through getProject/getArtifact,
 * which throw the same NotFound, so a missing slug and a hidden one look identical.
 */
export async function projectIdBySlug(ctx: Ctx, entitySlug: string, projectSlug: string): Promise<string> {
  const r = await ctx.db.selectFrom('projects as p').innerJoin('entities as e', 'e.id', 'p.entity_id').select('p.id')
    .where('e.slug', '=', entitySlug).where('p.slug', '=', projectSlug).executeTakeFirst();
  if (!r) throw new NotFound('project');
  return r.id;
}

export async function artifactIdBySlug(ctx: Ctx, entitySlug: string, artifactSlug: string): Promise<string> {
  const r = await ctx.db.selectFrom('artifacts as a').innerJoin('entities as e', 'e.id', 'a.entity_id').select('a.id')
    .where('e.slug', '=', entitySlug).where('a.slug', '=', artifactSlug).executeTakeFirst();
  if (!r) throw new NotFound('artifact');
  return r.id;
}

/** Readable path of an artifact. Call only after the caller has passed an access check on it. */
export async function artifactPathById(ctx: Ctx, artifactId: string): Promise<string> {
  const r = await ctx.db.selectFrom('artifacts as a').innerJoin('entities as e', 'e.id', 'a.entity_id')
    .select(['a.slug', 'e.slug as entitySlug']).where('a.id', '=', artifactId).executeTakeFirstOrThrow();
  return artifactPath(r.entitySlug, r.slug);
}
