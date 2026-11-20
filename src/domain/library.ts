import { effectiveRole, visibleProjectId, type Role } from './access';
import type { Actor, Ctx } from './ctx';

export type LibraryProject = { id: string; name: string; slug: string; entitySlug: string; entityName: string; role: Role; createdAt: string; archived: boolean };
export type LibraryArtifact = {
  id: string; slug: string; title: string; kind: 'html' | 'markdown' | 'file'; entitySlug: string; entityName: string;
  projectId: string | null; projectSlug: string | null; projectName: string | null; role: Role; updatedAt: string;
};
export type Library = {
  created: { projects: LibraryProject[]; artifacts: LibraryArtifact[] };
  shared: { projects: LibraryProject[]; artifacts: LibraryArtifact[] };
};

/**
 * Everything across all entities that the actor created, plus what others shared with them directly
 * (projects, and artifacts — including single artifacts shared from inside a project, shown without the project).
 * Every row is re-checked with effectiveRole, so deleted, lost-access and out-of-token-scope items drop out.
 */
export async function listLibrary(ctx: Ctx, actor: Actor): Promise<Library> {
  // ponytail: one access check per candidate row; fine for one person's items, batch in SQL if libraries get huge.
  const projectRows = (q: 'created' | 'shared') => {
    let b = ctx.db.selectFrom('projects as p').innerJoin('entities as e', 'e.id', 'p.entity_id')
      .select(['p.id', 'p.name', 'p.slug', 'p.created_at', 'p.archived_at', 'e.slug as entitySlug', 'e.name as entityName']);
    b = q === 'created'
      ? b.where('p.created_by', '=', actor.userId)
      : b.where('p.created_by', '!=', actor.userId).where((eb) => eb.exists(eb.selectFrom('share_members as s').select('s.user_id')
        .where('s.target_type', '=', 'project').whereRef('s.target_id', '=', 'p.id').where('s.user_id', '=', actor.userId)));
    return b.orderBy('p.created_at', 'desc').execute();
  };
  const artifactRows = (q: 'created' | 'shared') => {
    let b = ctx.db.selectFrom('artifacts as a').innerJoin('entities as e', 'e.id', 'a.entity_id')
      .leftJoin('projects as p', 'p.id', 'a.project_id')
      .select(['a.id', 'a.title', 'a.kind', 'a.slug', 'a.project_id', 'a.updated_at', 'p.slug as projectSlug', 'p.name as projectName', 'e.slug as entitySlug', 'e.name as entityName'])
      .where('a.deleted_at', 'is', null);
    b = q === 'created'
      ? b.where('a.created_by', '=', actor.userId)
      : b.where('a.created_by', '!=', actor.userId)
        .where((eb) => eb.exists(eb.selectFrom('share_members as s').select('s.user_id')
          .where('s.target_type', '=', 'artifact').whereRef('s.target_id', '=', 'a.id').where('s.user_id', '=', actor.userId)));
    return b.orderBy('a.updated_at', 'desc').execute();
  };

  const projects = async (q: 'created' | 'shared'): Promise<LibraryProject[]> => {
    const out: LibraryProject[] = [];
    for (const r of await projectRows(q)) {
      const role = await effectiveRole(ctx, actor, { type: 'project', id: r.id });
      if (role) out.push({ id: r.id, name: r.name, slug: r.slug, entitySlug: r.entitySlug, entityName: r.entityName, role, createdAt: r.created_at, archived: !!r.archived_at });
    }
    return out;
  };
  const artifacts = async (q: 'created' | 'shared'): Promise<LibraryArtifact[]> => {
    const out: LibraryArtifact[] = [];
    for (const r of await artifactRows(q)) {
      const role = await effectiveRole(ctx, actor, { type: 'artifact', id: r.id });
      if (role) {
        const shown = !!(await visibleProjectId(ctx, actor, r.project_id)); // artifact-only access: no project fields
        out.push({
          id: r.id, slug: r.slug, title: r.title, kind: r.kind, entitySlug: r.entitySlug, entityName: r.entityName,
          projectId: shown ? r.project_id : null, projectSlug: shown ? r.projectSlug : null, projectName: shown ? r.projectName : null,
          role, updatedAt: r.updated_at,
        });
      }
    }
    return out;
  };

  return {
    created: { projects: await projects('created'), artifacts: await artifacts('created') },
    shared: { projects: await projects('shared'), artifacts: await artifacts('shared') },
  };
}
