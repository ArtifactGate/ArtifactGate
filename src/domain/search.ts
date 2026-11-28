import { buildSnippet, extractSearchText, isSearchableProsePath } from '@/content/search-text';
import { listArtifacts } from './artifacts';
import type { Actor, Ctx } from './ctx';
import { listEntities } from './entities';
import { artifactPath, projectPath } from './locate';
import { listProjects } from './projects';
import { tagsFor } from './tags';
import { likeContains } from '@/db/portable';

export type TitleTier = 1 | 2 | 3 | 4;
export type SearchTier = TitleTier | 5;

export type OmniSearchResult = {
  type: 'entity' | 'project' | 'artifact';
  id: string;
  /** Projects only: archived (read-only, hidden from entity lists unless asked). */
  archived?: boolean;
  slug: string;
  title: string;
  href: string;
  kind?: 'html' | 'markdown' | 'file';
  entitySlug: string;
  entityName: string;
  projectSlug?: string | null;
  projectName?: string | null;
  tags: string[];
  updatedAt: string;
  match: 'title' | 'content';
  tier: SearchTier;
  snippet?: string;
};

const WORD_SPLIT = /[\s\-_/.,:;()[\]"'“”‘’]+/;
const isAscii = (s: string) => [...s].every((c) => c.charCodeAt(0) < 128);

/** Longest run of ASCII characters with a letter or digit in it (≥ 2 long), for a SQL pre-filter; else null. */
export function asciiRun(s: string): string | null {
  const best = (s.match(/[\x00-\x7f]+/g) ?? []).map((r) => r.trim()).filter((r) => r.length >= 2 && /[a-z0-9]/i.test(r))
    .sort((a, b) => b.length - a.length)[0];
  return best ?? null;
}

async function inChunks<T, R>(ids: T[], fn: (chunk: T[]) => Promise<R[]>, size = 400): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < ids.length; i += size) out.push(...(await fn(ids.slice(i, i + size))));
  return out;
}

/**
 * Classifies how strongly `title` (or optional `slug`) matches literal case-insensitive `query`.
 * Lower numbers sort first: 1 exact, 2 prefix, 3 word-prefix, 4 substring.
 */
export function rankTitleMatch(title: string, query: string, slug?: string): TitleTier | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const t = title.toLowerCase();
  const s = slug?.toLowerCase();
  if (t === q || (s !== undefined && s === q)) return 1;
  if (t.startsWith(q)) return 2;
  if (t.split(WORD_SPLIT).some((w) => w.length > 0 && w.startsWith(q))) return 3;
  if (t.includes(q)) return 4;
  return null;
}

/**
 * Lazily indexes any listed artifact whose current version is missing from `artifact_search` or stale.
 * Only call with artifact IDs the caller is already authorized to see.
 */
export async function ensureSearchIndexed(ctx: Ctx, artifactIds: string[]): Promise<void> {
  if (!artifactIds.length) return;
  const stale = await inChunks(artifactIds, (chunk) =>
    ctx.db.selectFrom('artifacts as a')
      .leftJoin('artifact_search as s', 's.artifact_id', 'a.id')
      .select(['a.id', 'a.kind', 'a.current_version_id', 'a.updated_at'])
      .where('a.id', 'in', chunk)
      .where('a.current_version_id', 'is not', null)
      .where((eb) => eb.or([eb('s.version_id', 'is', null), eb('s.version_id', '!=', eb.ref('a.current_version_id'))]))
      .execute(),
  );
  if (!stale.length) return;

  const versionIds = stale.map((r) => r.current_version_id!);
  const files = await inChunks(versionIds, (chunk) =>
    ctx.db.selectFrom('version_files')
      .select(['version_id', 'path', 'blob_sha256'])
      .where('version_id', 'in', chunk)
      .execute(),
  );
  const filesByVersion = new Map<string, { path: string; blob_sha256: string }[]>();
  for (const f of files) {
    const list = filesByVersion.get(f.version_id);
    if (list) list.push(f);
    else filesByVersion.set(f.version_id, [f]);
  }

  for (const row of stale) {
    const verId = row.current_version_id!;
    const verFiles = (filesByVersion.get(verId) ?? []).filter((f) => isSearchableProsePath(f.path));
    const loaded: { path: string; bytes: Uint8Array }[] = [];
    for (const f of verFiles) {
      const bytes = await ctx.blobs.get(f.blob_sha256);
      if (bytes) loaded.push({ path: f.path, bytes });
    }
    const bodyText = extractSearchText(row.kind, loaded);
    await ctx.db.insertInto('artifact_search')
      .values({ artifact_id: row.id, version_id: verId, body_text: bodyText, updated_at: row.updated_at })
      .onConflict((oc) => oc.column('artifact_id').doUpdateSet({ version_id: verId, body_text: bodyText, updated_at: row.updated_at }))
      .execute();
  }
}

/**
 * Searches indexed artifact prose content across pre-authorized artifact IDs.
 * Returns a map of `artifactId -> snippet` centered on the match.
 */
export async function searchArtifactBodies(ctx: Ctx, artifactIds: string[], query: string): Promise<Map<string, string>> {
  const q = query.trim();
  const out = new Map<string, string>();
  if (!q || !artifactIds.length) return out;

  await ensureSearchIndexed(ctx, artifactIds);
  const qLower = q.toLowerCase();
  // SQL LIKE folds case the same way on every dialect only for ASCII (SQLite's lower() leaves the rest alone), so a
  // query with other letters is matched in JS. The longest ASCII word run still narrows the rows in SQL (a body that
  // contains the query contains it); without one, rows come in small chunks and are dropped as soon as they're read,
  // so memory stays bounded however many artifacts the caller may see.
  const ascii = isAscii(qLower);
  const prefilter = ascii ? qLower : asciiRun(qLower);
  const chunkSize = prefilter ? 400 : 50;

  for (let i = 0; i < artifactIds.length; i += chunkSize) {
    let dbq = ctx.db.selectFrom('artifact_search')
      .select(['artifact_id', 'body_text'])
      .where('artifact_id', 'in', artifactIds.slice(i, i + chunkSize));
    if (prefilter) dbq = dbq.where((eb) => likeContains(eb.ref('body_text'), prefilter));
    for (const r of await dbq.execute()) {
      if (!ascii && !r.body_text.toLowerCase().includes(qLower)) continue;
      const snippet = buildSnippet(r.body_text, q);
      if (snippet) out.set(r.artifact_id, snippet);
    }
  }
  return out;
}

/**
 * Cross-entity (or entity-scoped) Omni-Search across titles and artifact content.
 * Always ranks title matches (Tiers 1–4) ahead of content-only matches (Tier 5).
 */
export async function omniSearch(
  ctx: Ctx,
  actor: Actor,
  input: { q: string; entityId?: string; limit?: number },
): Promise<OmniSearchResult[]> {
  const q = input.q.slice(0, 200).trim();
  if (!q) return [];

  const user = await ctx.db.selectFrom('users').select('status').where('id', '=', actor.userId).executeTakeFirst();
  if (!user || user.status !== 'active') return [];

  const entities = (await listEntities(ctx, actor)).filter((e) => !input.entityId || e.id === input.entityId);
  if (!entities.length) return [];

  const entityMap = new Map(entities.map((e) => [e.id, e]));
  const [projectsByEntity, allArtifacts] = await Promise.all([
    Promise.all(entities.map((e) => listProjects(ctx, actor, e.id))),
    listArtifacts(ctx, actor, input.entityId ? { entityId: input.entityId } : {}),
  ]);
  const projects = projectsByEntity.flat();
  const artifacts = allArtifacts.filter((a) => entityMap.has(a.entity_id));

  const bodySnippets = await searchArtifactBodies(ctx, artifacts.map((a) => a.id), q);
  const projectMap = new Map(projects.map((p) => [p.id, p]));
  const projectLast = new Map<string, string>();
  const entityLast = new Map<string, string>();
  const bump = (m: Map<string, string>, k: string, ts: string) => {
    if (ts > (m.get(k) ?? '')) m.set(k, ts);
  };
  for (const p of projects) {
    bump(projectLast, p.id, p.created_at);
    bump(entityLast, p.entity_id, p.created_at);
  }
  for (const a of artifacts) {
    if (a.project_id) bump(projectLast, a.project_id, a.updated_at);
    bump(entityLast, a.entity_id, a.updated_at);
  }

  const candidates: OmniSearchResult[] = [];

  if (!input.entityId) {
    for (const e of entities) {
      const tier = rankTitleMatch(e.name, q, e.slug);
      if (tier === null) continue;
      candidates.push({
        type: 'entity',
        id: e.id,
        slug: e.slug,
        title: e.name,
        href: `/e/${e.slug}`,
        entitySlug: e.slug,
        entityName: e.name,
        tags: [],
        updatedAt: entityLast.get(e.id) ?? '',
        match: 'title',
        tier,
      });
    }
  }

  for (const p of projects) {
    const e = entityMap.get(p.entity_id);
    if (!e) continue;
    const tier = rankTitleMatch(p.name, q, p.slug);
    if (tier === null) continue;
    candidates.push({
      type: 'project',
      id: p.id,
      ...(p.archived_at && { archived: true }),
      slug: p.slug,
      title: p.name,
      href: projectPath(e.slug, p.slug),
      entitySlug: e.slug,
      entityName: e.name,
      tags: [],
      updatedAt: projectLast.get(p.id) ?? p.created_at,
      match: 'title',
      tier,
    });
  }

  for (const a of artifacts) {
    const e = entityMap.get(a.entity_id);
    if (!e) continue;
    const titleTier = rankTitleMatch(a.title, q, a.slug);
    const snippet = bodySnippets.get(a.id);
    if (titleTier === null && snippet === undefined) continue;
    const p = a.project_id ? projectMap.get(a.project_id) : undefined;
    candidates.push({
      type: 'artifact',
      id: a.id,
      slug: a.slug,
      title: a.title,
      href: artifactPath(e.slug, a.slug),
      kind: a.kind,
      entitySlug: e.slug,
      entityName: e.name,
      projectSlug: p?.slug ?? null,
      projectName: p?.name ?? null,
      tags: [],
      updatedAt: a.updated_at,
      match: titleTier !== null ? 'title' : 'content',
      tier: titleTier ?? 5,
      ...(snippet !== undefined && { snippet }),
    });
  }

  candidates.sort((a, b) =>
    a.tier - b.tier
    || b.updatedAt.localeCompare(a.updatedAt)
    || a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));

  const limit = Math.min(Math.max(input.limit ?? 20, 1), 50);
  const top = candidates.slice(0, limit);
  const tagTargets = top.filter((r): r is OmniSearchResult & { type: 'project' | 'artifact' } => r.type !== 'entity')
    .map((r) => ({ type: r.type, id: r.id }));
  if (tagTargets.length) {
    const tagMap = await tagsFor(ctx, tagTargets);
    for (const r of top) {
      if (r.type !== 'entity') r.tags = tagMap.get(`${r.type}:${r.id}`) ?? [];
    }
  }
  return top;
}
