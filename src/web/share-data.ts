import { getArtifact } from '@/domain/artifacts';
import type { Actor, Ctx } from '@/domain/ctx';
import { Forbidden } from '@/domain/errors';
import { listGroupGrants } from '@/domain/group-grants';
import { listInvites } from '@/domain/invites';
import { artifactPathById, projectPath } from '@/domain/locate';
import { getProject } from '@/domain/projects';
import { listShareMembers } from '@/domain/sharing';
import { publicLinkState } from '@/domain/public-links';

export type ShareTarget = { type: 'project' | 'artifact'; id: string };

/**
 * Everything the share page and the share dialog show. Throws NotFound for someone without access. Only owners
 * (and entity/instance admins) can manage: everyone else gets the member list read-only, no invites or groups.
 */
export async function loadShare(ctx: Ctx, actor: Actor, target: ShareTarget) {
  const members = await listShareMembers(ctx, actor, target);
  const { title, backPath, project } = target.type === 'project'
    ? await getProject(ctx, actor, target.id).then((p) => ({ title: p.name, backPath: projectPath(p.entity_slug, p.slug), project: null }))
    : await getArtifact(ctx, actor, { artifactId: target.id }).then(async ({ artifact: a }) => ({
      title: a.title,
      backPath: await artifactPathById(ctx, a.id),
      // project_id is null when the actor can't see the project, so the note never names a hidden project.
      project: a.project_id ? await getProject(ctx, actor, a.project_id) : null,
    }));
  const invites = await listInvites(ctx, actor, { scope: target.type, id: target.id }).catch((e) => {
    if (e instanceof Forbidden) return null;
    throw e;
  });
  const canManage = invites !== null;
  const groups = canManage && ctx.config.google ? await listGroupGrants(ctx, actor, { scope: target.type, id: target.id }) : null;
  // Artifact owners (not project-level managers): the artifact's public link, if the entity allows them.
  const publicLink = target.type === 'artifact' && canManage
    ? await publicLinkState(ctx, actor, target.id).catch((e) => { if (e instanceof Forbidden || e?.code === 'not_found') return null; throw e; })
    : null;
  return {
    title,
    backPath,
    scopeNote: project ? { projectName: project.name, projectPath: projectPath(project.entity_slug, project.slug) } : null,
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
