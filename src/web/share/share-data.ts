import { getArtifact } from '@/domain/artifacts';
import type { Actor, Ctx } from '@/domain/ctx';
import { Forbidden } from '@/domain/errors';
import { listGroupGrants } from '@/domain/group-grants';
import { listInvites } from '@/domain/invites';
import { artifactPathById, folderPath, projectPath } from '@/domain/locate';
import { getFolder, visibleFolderPath } from '@/domain/folders';
import { getProject } from '@/domain/projects';
import { listShareMembers } from '@/domain/sharing';
import { publicLinkState } from '@/domain/public-links';

export type ShareTarget = { type: 'project' | 'folder' | 'artifact'; id: string };
/** The nearest place above the target the viewer can see (whose members also have access), or null. */
export type ShareScope = { name: string; path: string } | null;

/** Nearest visible container of something filed in `folderId` (null = project root) of project `projectId`. */
async function containerOf(ctx: Ctx, actor: Actor, folderId: string | null, projectId: string | null): Promise<ShareScope> {
  const crumbs = await visibleFolderPath(ctx, actor, folderId);
  const f = crumbs.at(-1);
  if (f) {
    const e = await ctx.db.selectFrom('folders as f').innerJoin('entities as e', 'e.id', 'f.entity_id').select('e.slug').where('f.id', '=', f.id).executeTakeFirstOrThrow();
    return { name: f.name, path: folderPath(e.slug, f.slug) };
  }
  if (!projectId) return null;
  const p = await getProject(ctx, actor, projectId);
  return { name: p.name, path: projectPath(p.entity_slug, p.slug) };
}

/**
 * Everything the share page and the share dialog show. Throws NotFound for someone without access. Only owners
 * (and entity/instance admins) can manage: everyone else gets the member list read-only, no invites or groups.
 */
export async function loadShare(ctx: Ctx, actor: Actor, target: ShareTarget) {
  const members = await listShareMembers(ctx, actor, target);
  let title: string, backPath: string, scope: ShareScope;
  if (target.type === 'project') {
    const p = await getProject(ctx, actor, target.id);
    [title, backPath, scope] = [p.name, projectPath(p.entity_slug, p.slug), null];
  } else if (target.type === 'folder') {
    const f = await getFolder(ctx, actor, target.id);
    [title, backPath] = [f.name, folderPath(f.entity_slug, f.slug)];
    // project / path are already cut to what the actor sees, so the note never names a hidden place.
    scope = await containerOf(ctx, actor, f.path.length > 1 ? f.path.at(-2)!.id : null, f.project?.id ?? null);
  } else {
    const { artifact: a } = await getArtifact(ctx, actor, { artifactId: target.id });
    [title, backPath, scope] = [a.title, await artifactPathById(ctx, a.id), await containerOf(ctx, actor, a.folder_id, a.project_id)];
  }
  const invites = await listInvites(ctx, actor, { scope: target.type, id: target.id }).catch((e) => {
    if (e instanceof Forbidden) return null;
    throw e;
  });
  const canManage = invites !== null;
  const groups = canManage && ctx.config.google ? await listGroupGrants(ctx, actor, { scope: target.type, id: target.id }) : null;
  // Artifact editors and owners: the artifact's public link (owners manage it, editors copy it).
  const publicLink = target.type === 'artifact'
    ? await publicLinkState(ctx, actor, target.id).catch((e) => { if (e instanceof Forbidden || e?.code === 'not_found') return null; throw e; })
    : null;
  return {
    title,
    backPath,
    scope,
    members,
    pending: invites?.filter((i) => !i.accepted_at) ?? [],
    canManage,
    groups,
    publicLink,
  };
}

/** Rows the dialog lets an owner change: not your own (no accidental self-demotion), not group/domain-managed ones (they'd come back). */
export const memberEditable = (m: { userId: string; source: string }, meId: string, canManage: boolean): boolean =>
  canManage && m.userId !== meId && !m.source.startsWith('group:') && m.source !== 'domain';

export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return words.length ? words.slice(0, 2).map((w) => w[0].toUpperCase()).join('') : '?';
}
