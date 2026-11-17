import { listArtifacts } from './artifacts';
import type { Actor, Ctx } from './ctx';
import { listProjects } from './projects';
import { tagsFor } from './tags';

export type BrowseItem = {
  type: 'project' | 'artifact';
  id: string;
  title: string;
  kind?: 'html' | 'markdown';
  projectId?: string | null;
  projectName?: string | null;
  tags: string[];
  updatedAt: string;
};

export type BrowseFilter = {
  entityId: string;
  tags?: string[];
  match?: 'all' | 'any';
  q?: string;
  sort?: 'updated' | 'name';
  /** Also include artifacts inside projects that match the tag filter. */
  deep?: boolean;
};

/**
 * Projects and entity-level artifacts of one entity, filtered by tags/search. Built on listProjects/listArtifacts,
 * so it shows exactly what those already allow the actor to see.
 */
export async function browseEntity(ctx: Ctx, actor: Actor, f: BrowseFilter): Promise<BrowseItem[]> {
  // ponytail: filters in memory over one entity's visible items; move to SQL if an entity grows to many thousands.
  const projects = await listProjects(ctx, actor, f.entityId);
  const artifacts = await listArtifacts(ctx, actor, { entityId: f.entityId });
  const tags = await tagsFor(ctx, [
    ...projects.map((p) => ({ type: 'project' as const, id: p.id })),
    ...artifacts.map((a) => ({ type: 'artifact' as const, id: a.id })),
  ]);
  const projectName = new Map(projects.map((p) => [p.id, p.name]));
  const lastTouched = new Map<string, string>();
  for (const a of artifacts) {
    if (a.project_id && a.updated_at > (lastTouched.get(a.project_id) ?? '')) lastTouched.set(a.project_id, a.updated_at);
  }

  const want = [...new Set((f.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean))];
  const tagMatch = (names: string[]) => {
    if (!want.length) return true;
    const have = new Set(names.map((n) => n.toLowerCase()));
    return f.match === 'any' ? want.some((t) => have.has(t)) : want.every((t) => have.has(t));
  };
  const q = f.q?.trim().toLowerCase();
  const textMatch = (s: string) => !q || s.toLowerCase().includes(q);

  const projectItems: BrowseItem[] = projects.map((p) => ({
    type: 'project', id: p.id, title: p.name, tags: tags.get(`project:${p.id}`) ?? [],
    updatedAt: [p.created_at, lastTouched.get(p.id) ?? ''].sort().at(-1)!,
  }));
  const matchingProjects = new Set(projectItems.filter((p) => tagMatch(p.tags)).map((p) => p.id));

  const items: BrowseItem[] = [
    ...projectItems.filter((p) => matchingProjects.has(p.id)),
    ...artifacts
      .map((a): BrowseItem => ({
        type: 'artifact', id: a.id, title: a.title, kind: a.kind, projectId: a.project_id,
        projectName: a.project_id ? projectName.get(a.project_id) ?? null : null,
        tags: tags.get(`artifact:${a.id}`) ?? [], updatedAt: a.updated_at,
      }))
      .filter((a) => (a.projectId
        // in-project artifacts only with `deep` and a tag filter: via their project's match or their own tags
        ? f.deep && want.length > 0 && (matchingProjects.has(a.projectId) || tagMatch(a.tags))
        : tagMatch(a.tags))),
  ].filter((i) => textMatch(i.title));

  return f.sort === 'name'
    ? items.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }))
    : items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
