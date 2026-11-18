import { listArtifacts } from './artifacts';
import type { Actor, Ctx } from './ctx';
import { listProjects } from './projects';
import { rankTitleMatch, searchArtifactBodies, type SearchTier } from './search';
import { matchesTags, tagsFor } from './tags';

export type BrowseItem = {
  type: 'project' | 'artifact';
  id: string;
  slug: string;
  title: string;
  kind?: 'html' | 'markdown';
  projectId?: string | null;
  projectName?: string | null;
  tags: string[];
  updatedAt: string;
  match?: 'title' | 'content';
  snippet?: string;
};

export type BrowseFilter = {
  entityId: string;
  tags?: string[];
  match?: 'all' | 'any';
  q?: string;
  sort?: 'updated' | 'name';
  /** Also include artifacts whose project (not the artifact itself) matches the tag filter. */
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

  const want = f.tags?.filter((t) => t.trim()) ?? [];
  const tagMatch = (names: string[]) => matchesTags(names, want, f.match);
  const q = f.q?.trim();

  const projectItems: BrowseItem[] = projects.map((p) => ({
    type: 'project', id: p.id, slug: p.slug, title: p.name, tags: tags.get(`project:${p.id}`) ?? [],
    updatedAt: [p.created_at, lastTouched.get(p.id) ?? ''].sort().at(-1)!,
  }));
  const matchingProjects = new Set(projectItems.filter((p) => tagMatch(p.tags)).map((p) => p.id));

  const candidates: BrowseItem[] = [
    ...projectItems.filter((p) => matchingProjects.has(p.id)),
    ...artifacts
      .map((a): BrowseItem => ({
        type: 'artifact', id: a.id, slug: a.slug, title: a.title, kind: a.kind, projectId: a.project_id,
        projectName: a.project_id ? projectName.get(a.project_id) ?? null : null,
        tags: tags.get(`artifact:${a.id}`) ?? [], updatedAt: a.updated_at,
      }))
      .filter((a) => (a.projectId
        // In-project artifacts show when they carry a filtered tag themselves, when `deep` pulls them in through
        // their project's tags, or when searching. A plain listing reaches them through their project.
        ? (want.length ? tagMatch(a.tags) || (!!f.deep && matchingProjects.has(a.projectId)) : !!q)
        : tagMatch(a.tags))),
  ];

  const bySort = (a: BrowseItem, b: BrowseItem) =>
    f.sort === 'name'
      ? a.title.localeCompare(b.title, undefined, { sensitivity: 'base' })
      : b.updatedAt.localeCompare(a.updatedAt);

  if (!q) return candidates.sort(bySort);

  const bodySnippets = await searchArtifactBodies(
    ctx,
    candidates.filter((i) => i.type === 'artifact').map((i) => i.id),
    q,
  );

  const ranked: { item: BrowseItem; tier: SearchTier }[] = [];
  for (const item of candidates) {
    const titleTier = rankTitleMatch(item.title, q);
    const snippet = item.type === 'artifact' ? bodySnippets.get(item.id) : undefined;
    if (titleTier !== null) {
      ranked.push({ tier: titleTier, item: { ...item, match: 'title', ...(snippet !== undefined && { snippet }) } });
    } else if (snippet !== undefined) {
      ranked.push({ tier: 5, item: { ...item, match: 'content', snippet } });
    }
  }

  return ranked
    .sort((a, b) => a.tier - b.tier || bySort(a.item, b.item))
    .map((r) => r.item);
}
