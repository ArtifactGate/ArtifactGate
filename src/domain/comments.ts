import { inChunks } from '@/db/chunks';
import crypto from 'node:crypto';
import { sql } from 'kysely';
import type { CommentsTable } from '@/db/types';
import { renderCommentMarkdown } from '@/content/comment-markdown';
import { renderMarkdownBody } from '@/content/markdown';
import { collapseWs, visibleText } from '@/content/visible-text';
import { effectiveRole, requireRole } from './access';
import { getArtifact } from './artifacts';
import { recordAudit, recordAuditMany } from './audit';
import type { Actor, Ctx } from './ctx';
import { Forbidden, InvalidInput, NotFound } from './errors';
import { pickPath } from './paths';

/** Fractions of the image's natural size, 0..1; a point has w = h = 0. */
export type Region = { x: number; y: number; w: number; h: number };
export type TextAnchor = { file: string; quote: string; prefix?: string; suffix?: string };
export type RegionAnchor = { file: string; region: Region };
export type Anchor = TextAnchor | RegionAnchor;
export const isRegionAnchor = (a: Anchor): a is RegionAnchor => 'region' in a && !!a.region;
/** Raster images take point/region anchors (SVG is a document: text quotes). */
export const isRegionImage = (contentType: string) => /^image\//i.test(contentType) && !/^image\/svg/i.test(contentType);
export type CommentRow = CommentsTable;
export type CommentView = {
  id: string;
  author: { id: string; name: string };
  bodyHtml: string;
  bodyText: string;
  anchor: Anchor | null;
  createdAt: string;
  editedAt: string | null;
  resolvedAt: string | null;
  deleted: boolean;
  canEdit: boolean;
  canDelete: boolean;
};
export type Thread = { root: CommentView; replies: CommentView[]; onVersion: number; anchorFound: boolean | null };

const MAX_BODY = 10_000;
const MAX_QUOTE = 500;
const MAX_CONTEXT = 64;

function validBody(body: string): string {
  const b = body.trim();
  if (!b) throw new InvalidInput('comment is empty', 'body');
  if (b.length > MAX_BODY) throw new InvalidInput(`comment is longer than ${MAX_BODY} characters`, 'body');
  return b;
}

const round = (n: number) => Math.round(n * 10_000) / 10_000;

function validRegion(r: unknown): Region {
  const o = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
  const [x, y, w, h] = (['x', 'y', 'w', 'h'] as const).map((k) => o[k]);
  const ok = [x, y, w, h].every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1);
  if (!ok || (x as number) + (w as number) > 1.0001 || (y as number) + (h as number) > 1.0001) {
    throw new InvalidInput('anchor region must be x, y, w, h between 0 and 1, inside the image', 'anchor');
  }
  return { x: round(x as number), y: round(y as number), w: round(Math.min(w as number, 1 - (x as number))), h: round(Math.min(h as number, 1 - (y as number))) };
}

function validAnchor(a: Anchor, files: { path: string; contentType: string }[], kind: string): Anchor {
  const stored = typeof a?.file === 'string' ? pickPath(files.map((f) => f.path), a.file) : undefined;
  const file = files.find((f) => f.path === stored);
  if (!file) throw new InvalidInput('anchor file is not in this version', 'anchor');
  const raw = a as Partial<TextAnchor & RegionAnchor>;
  if (raw.region !== undefined) {
    if (raw.quote !== undefined) throw new InvalidInput('anchor has either a quote or a region, not both', 'anchor');
    // Only a file artifact's image is shown where regions can be picked and pinned (images inside sites aren't).
    if (kind !== 'file' || !isRegionImage(file.contentType)) throw new InvalidInput('region anchors are only for image file artifacts (png, jpeg, gif, webp, …)', 'anchor');
    return { file: file.path, region: validRegion(raw.region) };
  }
  if (raw.quote === undefined) throw new InvalidInput('anchor needs a quote or a region', 'anchor');
  if (typeof raw.quote !== 'string' || !raw.quote.trim() || raw.quote.length > MAX_QUOTE) throw new InvalidInput(`anchor quote must be 1-${MAX_QUOTE} characters`, 'anchor');
  for (const k of ['prefix', 'suffix'] as const) {
    if (raw[k] !== undefined && (typeof raw[k] !== 'string' || raw[k]!.length > MAX_CONTEXT)) throw new InvalidInput(`anchor ${k} must be at most ${MAX_CONTEXT} characters`, 'anchor');
  }
  return { file: file.path, quote: raw.quote, ...(raw.prefix && { prefix: raw.prefix }), ...(raw.suffix && { suffix: raw.suffix }) };
}

/** Loads a comment and checks the actor's role on its artifact (NotFound when no access). */
async function loadComment(ctx: Ctx, actor: Actor, commentId: string, min: 'viewer' | 'commenter') {
  const c = await ctx.db.selectFrom('comments').selectAll().where('id', '=', commentId).executeTakeFirst();
  if (!c) throw new NotFound('comment');
  const role = await requireRole(ctx, actor, { type: 'artifact', id: c.artifact_id }, min);
  const { entity_id } = await ctx.db.selectFrom('artifacts').select('entity_id').where('id', '=', c.artifact_id).executeTakeFirstOrThrow();
  return { c, role, entityId: entity_id };
}

export async function addComment(
  ctx: Ctx, actor: Actor,
  input: { artifactId: string; version?: number; body: string; anchor?: Anchor | null },
): Promise<CommentRow> {
  await requireRole(ctx, actor, { type: 'artifact', id: input.artifactId }, 'commenter');
  const { artifact, version, files } = await getArtifact(ctx, actor, { artifactId: input.artifactId, version: input.version });
  const body = validBody(input.body);
  const anchor = input.anchor ? validAnchor(input.anchor, files, artifact.kind) : null;
  const row: CommentRow = {
    id: crypto.randomUUID(), artifact_id: artifact.id, version_id: version.id, parent_id: null, author_id: actor.userId,
    body, anchor: anchor ? JSON.stringify(anchor) : null, resolved_at: null, resolved_by: null, edited_at: null, deleted_at: null,
    created_at: new Date().toISOString(),
  };
  await ctx.db.transaction().execute(async (trx) => {
    await trx.insertInto('comments').values(row).execute();
    await recordAudit(ctx, { actor, action: 'comment.created', targetType: 'comment', targetId: row.id, entityId: artifact.entity_id, metadata: { artifactId: artifact.id } }, trx);
  });
  return row;
}

/** Replies always attach to the thread's root (threads are one level deep). */
export async function replyComment(ctx: Ctx, actor: Actor, input: { commentId: string; body: string }): Promise<CommentRow> {
  const { c, entityId } = await loadComment(ctx, actor, input.commentId, 'commenter');
  const root = c.parent_id ? await ctx.db.selectFrom('comments').selectAll().where('id', '=', c.parent_id).executeTakeFirstOrThrow() : c;
  const row: CommentRow = {
    id: crypto.randomUUID(), artifact_id: root.artifact_id, version_id: root.version_id, parent_id: root.id, author_id: actor.userId,
    body: validBody(input.body), anchor: null, resolved_at: null, resolved_by: null, edited_at: null, deleted_at: null,
    created_at: new Date().toISOString(),
  };
  await ctx.db.transaction().execute(async (trx) => {
    await trx.insertInto('comments').values(row).execute();
    await recordAudit(ctx, { actor, action: 'comment.created', targetType: 'comment', targetId: row.id, entityId, metadata: { artifactId: root.artifact_id, replyTo: root.id } }, trx);
  });
  return row;
}

export async function editComment(ctx: Ctx, actor: Actor, input: { commentId: string; body: string }): Promise<void> {
  const { c, entityId } = await loadComment(ctx, actor, input.commentId, 'commenter');
  if (c.author_id !== actor.userId || c.deleted_at) throw new Forbidden('only the author can edit a comment');
  await ctx.db.transaction().execute(async (trx) => {
    await trx.updateTable('comments').set({ body: validBody(input.body), edited_at: new Date().toISOString() }).where('id', '=', c.id).execute();
    await recordAudit(ctx, { actor, action: 'comment.edited', targetType: 'comment', targetId: c.id, entityId }, trx);
  });
}

/** Author, project/artifact owner, or entity admin. A root with replies is blanked (replies stay); anything else is removed. */
export async function deleteComment(ctx: Ctx, actor: Actor, commentId: string): Promise<void> {
  const c = await ctx.db.selectFrom('comments').selectAll().where('id', '=', commentId).executeTakeFirst();
  if (!c) throw new NotFound('comment');
  const role = await requireRole(ctx, actor, { type: 'artifact', id: c.artifact_id }, 'viewer');
  if (c.author_id !== actor.userId && role !== 'owner') throw new Forbidden('only the author or an owner can delete this comment');
  if (actor.tokenScope === 'read') throw new Forbidden('read-only token');
  const { entity_id } = await ctx.db.selectFrom('artifacts').select('entity_id').where('id', '=', c.artifact_id).executeTakeFirstOrThrow();
  const hasReplies = !c.parent_id && !!(await ctx.db.selectFrom('comments').select('id').where('parent_id', '=', c.id).executeTakeFirst());
  await ctx.db.transaction().execute(async (trx) => {
    if (hasReplies) await trx.updateTable('comments').set({ body: '', anchor: null, deleted_at: new Date().toISOString() }).where('id', '=', c.id).execute();
    else await trx.deleteFrom('comments').where('id', '=', c.id).execute();
    if (c.parent_id) {
      // Last reply under an already-deleted root: drop the now-empty thread too.
      const root = await trx.selectFrom('comments').select('deleted_at').where('id', '=', c.parent_id).executeTakeFirst();
      const left = await trx.selectFrom('comments').select('id').where('parent_id', '=', c.parent_id).executeTakeFirst();
      if (root?.deleted_at && !left) await trx.deleteFrom('comments').where('id', '=', c.parent_id).execute();
    }
    await recordAudit(ctx, { actor, action: 'comment.deleted', targetType: 'comment', targetId: c.id, entityId: entity_id }, trx);
  });
}

export async function setResolved(ctx: Ctx, actor: Actor, input: { commentId: string; resolved: boolean }): Promise<void> {
  const { c, entityId } = await loadComment(ctx, actor, input.commentId, 'commenter');
  if (c.parent_id) throw new InvalidInput('only a thread (its first comment) can be resolved', 'commentId');
  const now = new Date().toISOString();
  await ctx.db.transaction().execute(async (trx) => {
    await trx.updateTable('comments')
      .set(input.resolved ? { resolved_at: now, resolved_by: actor.userId } : { resolved_at: null, resolved_by: null })
      .where('id', '=', c.id).execute();
    await recordAudit(ctx, { actor, action: input.resolved ? 'comment.resolved' : 'comment.reopened', targetType: 'comment', targetId: c.id, entityId }, trx);
  });
}

const MAX_BULK = 500;

/**
 * Resolves several open threads at once (commenter+, like one): the given root comment ids, or every open thread
 * visible on `version` (latest by default). One transaction, one `comment.resolved` audit event per thread.
 */
export async function resolveThreads(
  ctx: Ctx, actor: Actor, input: { artifactId: string; version?: number; commentIds?: string[] },
): Promise<{ resolved: string[] }> {
  await requireRole(ctx, actor, { type: 'artifact', id: input.artifactId }, 'commenter');
  const { version } = await getArtifact(ctx, actor, { artifactId: input.artifactId, version: input.version });
  if (input.commentIds && (!Array.isArray(input.commentIds) || input.commentIds.length > MAX_BULK)) throw new InvalidInput(`at most ${MAX_BULK} threads at a time`, 'commentIds');
  const { entity_id: entityId } = await ctx.db.selectFrom('artifacts').select('entity_id').where('id', '=', input.artifactId).executeTakeFirstOrThrow();
  let q = ctx.db.selectFrom('comments as c').innerJoin('versions as v', 'v.id', 'c.version_id').select('c.id')
    .where('c.artifact_id', '=', input.artifactId).where('c.parent_id', 'is', null).where('c.resolved_at', 'is', null)
    .where('v.number', '<=', version.number);
  if (input.commentIds) {
    if (!input.commentIds.length) return { resolved: [] };
    q = q.where('c.id', 'in', input.commentIds);
  }
  const ids = (await q.orderBy('c.created_at').limit(MAX_BULK + 1).execute()).map((r) => r.id);
  if (ids.length > MAX_BULK) throw new InvalidInput(`more than ${MAX_BULK} open threads: resolve them in batches (pass comment ids)`, 'commentIds');
  if (!ids.length) return { resolved: [] };
  const now = new Date().toISOString();
  const resolved = await ctx.db.transaction().execute(async (trx) => {
    // Only still-open ones: a thread someone resolved meanwhile keeps its resolver and isn't counted or audited as ours.
    // One row at a time (no RETURNING on MySQL): each update says whether it was still open.
    const done: string[] = [];
    for (const id of ids) {
      const r = await trx.updateTable('comments').set({ resolved_at: now, resolved_by: actor.userId })
        .where('id', '=', id).where('resolved_at', 'is', null).executeTakeFirst();
      if (Number(r.numUpdatedRows) === 1) done.push(id);
    }
    await recordAuditMany(ctx, done.map((id) => ({ actor, action: 'comment.resolved', targetType: 'comment', targetId: id, entityId, metadata: { bulk: true } })), trx);
    return done;
  });
  return { resolved: ids.filter((id) => resolved.includes(id)) };
}

/**
 * Threads visible on a version: every thread started on that version or an earlier one ("carry forward").
 * `anchorFound` says whether an anchored quote still appears in that file of the viewed version (region: the image is still there).
 */
export async function listThreads(ctx: Ctx, actor: Actor, input: { artifactId: string; version?: number; unresolvedOnly?: boolean }): Promise<Thread[]> {
  const { version, files } = await getArtifact(ctx, actor, { artifactId: input.artifactId, version: input.version });
  const role = await effectiveRole(ctx, actor, { type: 'artifact', id: input.artifactId });
  const rows = await ctx.db.selectFrom('comments as c')
    .innerJoin('versions as v', 'v.id', 'c.version_id')
    .innerJoin('users as u', 'u.id', 'c.author_id')
    .select(['c.id', 'c.parent_id', 'c.author_id', 'c.body', 'c.anchor', 'c.created_at', 'c.edited_at', 'c.resolved_at', 'c.deleted_at', 'v.number', 'u.name'])
    .where('c.artifact_id', '=', input.artifactId).where('v.number', '<=', version.number)
    .orderBy('c.created_at').execute();

  const view = (r: (typeof rows)[number]): CommentView => {
    const deleted = !!r.deleted_at;
    return {
      id: r.id,
      author: { id: r.author_id, name: r.name },
      bodyHtml: deleted ? '' : renderCommentMarkdown(r.body),
      bodyText: deleted ? '' : r.body,
      anchor: r.anchor ? (JSON.parse(r.anchor) as Anchor) : null,
      createdAt: r.created_at,
      editedAt: r.edited_at,
      resolvedAt: r.resolved_at,
      deleted,
      canEdit: !deleted && r.author_id === actor.userId && actor.tokenScope !== 'read',
      canDelete: !deleted && (r.author_id === actor.userId || role === 'owner') && actor.tokenScope !== 'read',
    };
  };

  const fileText = new Map<string, string | null>();
  const textOf = async (path: string) => {
    if (!fileText.has(path)) {
      // An anchor from before paths were folded (`Notes.md`) still finds the file (`notes.md`).
      const stored = pickPath(files.map((x) => x.path), path);
      const f = files.find((x) => x.path === stored);
      const bytes = f ? await ctx.blobs.get(f.sha256) : null;
      // Compare against what the reader saw (rendered text), not the raw source: quotes come from the page.
      const raw = bytes ? new TextDecoder().decode(bytes) : null;
      fileText.set(path, raw === null ? null : visibleText(path.toLowerCase().endsWith('.md') ? renderMarkdownBody(raw) : raw));
    }
    return fileText.get(path)!;
  };

  const threads: Thread[] = [];
  for (const r of rows.filter((x) => !x.parent_id)) {
    if (input.unresolvedOnly && r.resolved_at) continue;
    const root = view(r);
    const replies = rows.filter((x) => x.parent_id === r.id).map(view);
    const a = root.anchor;
    let anchorFound: boolean | null = null;
    // A region stays meaningful while that file is still an image in this version (its content may have changed).
    if (a && isRegionAnchor(a)) {
      const stored = pickPath(files.map((x) => x.path), a.file);
      anchorFound = files.some((f) => f.path === stored && isRegionImage(f.contentType));
    }
    else if (a) anchorFound = !!(await textOf(a.file))?.includes(collapseWs(a.quote));
    threads.push({ root, replies, onVersion: Number(r.number), anchorFound });
  }
  return threads.sort((x, y) => Number(!!x.root.resolvedAt) - Number(!!y.root.resolvedAt));
}

/** The thread a comment belongs to (its root's), as listThreads shows it on the latest version. Viewer+. */
export async function getThread(ctx: Ctx, actor: Actor, commentId: string): Promise<Thread> {
  const { c } = await loadComment(ctx, actor, commentId, 'viewer');
  const rootId = c.parent_id ?? c.id;
  const t = (await listThreads(ctx, actor, { artifactId: c.artifact_id })).find((x) => x.root.id === rootId);
  if (!t) throw new NotFound('comment');
  return t;
}

/**
 * Per artifact: open threads (unresolved roots, as listThreads shows them) and the newest live comment or reply. No access check:
 * callers pass ids they already got from listArtifacts. One grouped query per chunk of ids (`inChunks`).
 */
export async function commentStats(ctx: Ctx, artifactIds: string[]): Promise<Map<string, { open: number; last: string | null }>> {
  const out = new Map<string, { open: number; last: string | null }>();
  const rows = await inChunks(artifactIds, (chunk) => ctx.db.selectFrom('comments')
    .select(['artifact_id',
      // A root deleted after it got replies stays as a placeholder thread and still counts, as in listThreads.
      sql<number>`sum(case when parent_id is null and resolved_at is null then 1 else 0 end)`.as('open'),
      sql<string | null>`max(case when deleted_at is null then created_at end)`.as('last')])
    .where('artifact_id', 'in', chunk).groupBy('artifact_id').execute());
  for (const r of rows) out.set(r.artifact_id, { open: Number(r.open ?? 0), last: r.last ?? null });
  return out;
}
