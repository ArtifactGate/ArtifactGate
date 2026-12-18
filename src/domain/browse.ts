import { listArtifacts } from './artifacts';
import { commentStats } from './comments';
import type { Actor, Ctx } from './ctx';
import { sharedFolders, visibleFolderPaths } from './folders';
import { listProjects } from './projects';
import { rankTitleMatch, searchArtifactBodies, type SearchTier } from './search';
import { matchesTags, tagsFor } from './tags';

export type BrowseItem = {
  type: 'project' | 'folder' | 'artifact';
  id: string;
  slug: string;
  title: string;
  kind?: 'html' | 'markdown' | 'file';
  projectId?: string | null;
  projectName?: string | null;
  /** Artifacts: names of the folders it sits in that the viewer can see (outermost first); [] at a project root or when hidden. */
  folderNames?: string[];
  tags: string[];
  updatedAt: string;
  archived?: boolean;
  /** Open (unresolved) comment threads; for a project, summed over its artifacts the viewer can see. */
  openComments: number;
  /** Newest comment or reply, same scope; null when there are none. */
  lastCommentAt: string | null;
  match?: 'title' | 'content';
  snippet?: string;
};

export type BrowseFilter = {
  entityId: string;
  tags?: string[];
  match?: 'all' | 'any';
  q?: string;
  sort?: 'updated' | 'name' | 'comments';
  /** Include archived projects (hidden by default). */
  archived?: boolean;
  /** Only items with open comment threads. */
  openOnly?: boolean;
  /** Also include artifacts whose project (not the artifact itself) matches the tag filter. */
  deep?: boolean;
};

/**
 * Projects, folders reached only through a folder share, and entity-level artifacts of one entity, filtered by
 * tags/search. Built on listProjects/listArtifacts/sharedFolders, so it shows exactly what those already allow the
 * actor to see. Artifacts inside a visible project or folder are reached through it (they show here when searching
 * or filtering by tag).
 */
export async function browseEntity(ctx: Ctx, actor: Actor, f: BrowseFilter): Promise<BrowseItem[]> {
  // ponytail: filters in memory over one entity's visible items; move to SQL if an entity grows to many thousands.
  const allProjects = await listProjects(ctx, actor, f.entityId);
  const projects = allProjects.filter((p) => f.archived || !p.archived_at);
  const artifacts = await listArtifacts(ctx, actor, { entityId: f.entityId });
  const folders = await sharedFolders(ctx, actor, f.entityId);
  const folderNames = await visibleFolderPaths(ctx, actor, artifacts.map((a) => a.folder_id));
  const tags = await tagsFor(ctx, [
    ...projects.map((p) => ({ type: 'project' as const, id: p.id })),
    ...artifacts.map((a) => ({ type: 'artifact' as const, id: a.id })),
  ]);
  const projectName = new Map(allProjects.map((p) => [p.id, p.name])); // artifacts of archived projects still show "in <project>"
  const stats = await commentStats(ctx, artifacts.map((a) => a.id));
  const projectStats = new Map<string, { open: number; last: string | null }>();
  for (const a of artifacts) {
    const s = stats.get(a.id);
    if (!a.project_id || !s) continue;
    const acc = projectStats.get(a.project_id) ?? { open: 0, last: null };
    const last = [acc.last, s.last].filter((x): x is string => !!x).sort().at(-1) ?? null;
    projectStats.set(a.project_id, { open: acc.open + s.open, last });
  }
  const statsOf = (s?: { open: number; last: string | null }) => ({ openComments: s?.open ?? 0, lastCommentAt: s?.last ?? null });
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
    archived: !!p.archived_at, ...statsOf(projectStats.get(p.id)),
  }));
  const matchingProjects = new Set(projectItems.filter((p) => tagMatch(p.tags)).map((p) => p.id));
  // Folders carry no tags: they show in a plain listing or a search by name.
  const folderItems: BrowseItem[] = want.length ? [] : folders.map((x) => ({
    type: 'folder', id: x.id, slug: x.slug, title: x.name, tags: [], updatedAt: x.created_at, openComments: 0, lastCommentAt: null,
  }));

  const candidates: BrowseItem[] = [
    ...projectItems.filter((p) => matchingProjects.has(p.id)),
    ...folderItems,
    ...artifacts
      .map((a): BrowseItem => ({
        type: 'artifact', id: a.id, slug: a.slug, title: a.title, kind: a.kind, projectId: a.project_id,
        projectName: a.project_id ? projectName.get(a.project_id) ?? null : null,
        folderNames: a.folder_id ? (folderNames.get(a.folder_id) ?? []).map((c) => c.name) : [],
        tags: tags.get(`artifact:${a.id}`) ?? [], updatedAt: a.updated_at, ...statsOf(stats.get(a.id)),
      }))
      .filter((a) => (a.projectId || a.folderNames!.length
        // In-project (or in-folder) artifacts show when they carry a filtered tag themselves, when `deep` pulls them
        // in through their project's tags, or when searching. A plain listing reaches them through their project/folder.
        ? (want.length ? tagMatch(a.tags) || (!!f.deep && !!a.projectId && matchingProjects.has(a.projectId)) : !!q)
        : tagMatch(a.tags))),
  ];

  const byUpdated = (a: BrowseItem, b: BrowseItem) => b.updatedAt.localeCompare(a.updatedAt);
  const bySort = (a: BrowseItem, b: BrowseItem) =>
    f.sort === 'name' ? a.title.localeCompare(b.title, undefined, { sensitivity: 'base' })
      // Newest comment first; items without comments after all that have some, then by last update.
      : f.sort === 'comments' ? (b.lastCommentAt ?? '').localeCompare(a.lastCommentAt ?? '') || byUpdated(a, b)
        : byUpdated(a, b);

  if (f.openOnly) candidates.splice(0, candidates.length, ...candidates.filter((i) => i.openComments > 0));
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
