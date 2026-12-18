import { effectiveRole, roleAtLeast } from './access';
import type { Actor, Ctx } from './ctx';
import { listProjectFolders } from './folders';
import { listProjects } from './projects';

/** One place an artifact may be moved to: `none` (no project), `p:<projectId>` (its root) or `f:<folderId>`. */
export type MoveDestination = { value: string; label: string };
export const parseDestination = (v: string): { toProjectId?: string | null; toFolderId?: string | null } =>
  v.startsWith('f:') ? { toFolderId: v.slice(2) } : v.startsWith('p:') ? { toProjectId: v.slice(2), toFolderId: null } : { toProjectId: null, toFolderId: null };

/**
 * Where this actor may move the artifact, by the rules of `moveArtifact` (owner on it and on the folder / project it
 * leaves, editor on where it lands), plus where it is now (`current`). null when they can't move it at all. Labels
 * only name places the actor can see.
 */
export async function moveDestinations(ctx: Ctx, actor: Actor, artifactId: string): Promise<{ current: string; options: MoveDestination[] } | null> {
  if ((await effectiveRole(ctx, actor, { type: 'artifact', id: artifactId })) !== 'owner') return null;
  const a = await ctx.db.selectFrom('artifacts').select(['entity_id', 'project_id', 'folder_id']).where('id', '=', artifactId).executeTakeFirstOrThrow();
  if (a.folder_id && (await effectiveRole(ctx, actor, { type: 'folder', id: a.folder_id })) !== 'owner') return null;
  const projectRole = a.project_id ? await effectiveRole(ctx, actor, { type: 'project', id: a.project_id }) : null;
  const leaveProject = !a.project_id || projectRole === 'owner';

  const options: MoveDestination[] = [];
  if (leaveProject) options.push({ value: 'none', label: 'No project (own sharing)' });
  const projects = leaveProject
    ? (await listProjects(ctx, actor, a.entity_id)).filter((p) => !p.archived_at || p.id === a.project_id)
    : [];
  // The current project even when hidden: someone shared on one of its folders can move within the folders they see.
  const ids = new Map(projects.map((p) => [p.id, p.name as string | null]));
  if (a.project_id && !ids.has(a.project_id)) ids.set(a.project_id, projectRole ? (await ctx.db.selectFrom('projects').select('name').where('id', '=', a.project_id).executeTakeFirstOrThrow()).name : null);
  for (const [projectId, name] of ids) {
    if (name !== null && roleAtLeast(await effectiveRole(ctx, actor, { type: 'project', id: projectId }), 'editor')) options.push({ value: `p:${projectId}`, label: name });
    const folders = await listProjectFolders(ctx, actor, projectId);
    const byId = new Map(folders.map((f) => [f.id, f]));
    for (const f of folders) {
      if (!roleAtLeast(f.role, 'editor')) continue;
      // Visible levels only: a hidden project or parent folder is left out of the label.
      const parts = [name, f.parent_id ? byId.get(f.parent_id)?.name : undefined, f.name].filter((x): x is string => !!x);
      options.push({ value: `f:${f.id}`, label: parts.join(' / ') });
    }
  }
  const current = a.folder_id ? `f:${a.folder_id}` : a.project_id && projectRole ? `p:${a.project_id}` : 'none';
  if (!options.some((o) => o.value === current)) return null; // nowhere it could be seen moving from
  return options.length > 1 ? { current, options } : null;
}
