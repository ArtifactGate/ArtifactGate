import { lockRow } from '@/db/lock';
import crypto from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import { extractSearchText } from '@/content/search-text';
import { zip } from '@/content/zip';
import type { ArtifactsTable, DB, VersionsTable } from '@/db/types';
import { effectiveRole, isEntityMember, isInstanceAdmin, requireEntityCreator, requireRole, visibleFolderId, visibleProjectId, ownedArtifacts } from './access';
import { assertFolderLiveLocked, destinationFolder } from './folders';
import { recordAudit } from './audit';
import type { Actor, Ctx } from './ctx';
import { Conflict, Forbidden, InvalidInput, NotFound } from './errors';
import { checkFilePath, contentTypeFor, entryPath, foldPath, isTextPath, normalizeFilePath, pickPath } from './paths';
import { assertProjectActive, assertProjectActiveLocked } from './projects';
import { slugify, uniqueSlug } from './slug';
import { retryOnUnique } from '@/db/errors';
import { inChunks } from '@/db/chunks';
import { mapLimit } from '@/lib/concurrency';
import { count } from '@/ops/telemetry';

export type ContentFileInput = { path: string; content: string; encoding: 'utf8' | 'base64' };
/** Content as sent by clients, or bytes already in hand (staged uploads; never reachable from MCP/HTTP input schemas). */
/** `sha256` on bytes: already in the blob store under that hash (a staged upload read it from there): not written again. */
export type FileInput = ContentFileInput | { path: string; bytes: Uint8Array; sha256?: string };
export type Artifact = ArtifactsTable;
export type Version = VersionsTable;
export type ArtifactSummary = Pick<Artifact, 'id' | 'entity_id' | 'project_id' | 'folder_id' | 'slug' | 'title' | 'kind' | 'updated_at'>;
/** Runs inside the publishing transaction (staged uploads mark themselves committed atomically with the version). */
export type OnCommit = (trx: Transaction<DB>, published: { artifactId: string; version: number }) => Promise<void>;
type FileMeta = { path: string; contentType: string; size: number; sha256: string };

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
/** Files per version, however they arrive (inline, staged, or merged by a partial update): a byte cap alone lets many tiny files through. */
export const MAX_FILES = 10_000;

/** Validate + decode every file before anything is written. */
function decodeFiles(ctx: Ctx, kind: Artifact['kind'], files: FileInput[]) {
  const decoded = decodeSent(ctx, kind, files);
  if (!decoded.length) throw new InvalidInput('at least one file required', 'files');
  checkShape(kind, decoded.map((d) => d.path));
  return decoded;
}

/** The files a request carries (paths, duplicates, size cap); no check on what the whole version looks like. */
function decodeSent(ctx: Ctx, kind: Artifact['kind'], files: FileInput[]) {
  if (files.length > MAX_FILES) throw new InvalidInput(`at most ${MAX_FILES} files`, 'files');
  const seen = new Set<string>();
  let total = 0;
  const decoded = files.map((f) => {
    const path = normalizeFilePath(f.path, { anyExtension: kind === 'file' });
    if (seen.has(path)) throw new InvalidInput(`duplicate file path ${path}${path === f.path ? '' : ` (paths are stored in lower case: ${f.path})`}`, 'files');
    seen.add(path);
    let bytes: Uint8Array;
    let sha256: string | undefined;
    if ('bytes' in f) ({ bytes, sha256 } = f);
    else {
      if (f.encoding === 'base64' && !BASE64.test(f.content)) throw new InvalidInput(`file ${path}: invalid base64`, 'files');
      bytes = f.encoding === 'base64' ? new Uint8Array(Buffer.from(f.content, 'base64')) : new TextEncoder().encode(f.content);
    }
    total += bytes.byteLength;
    return { path, bytes, sha256 };
  });
  if (total > ctx.config.maxUploadBytes) throw new InvalidInput(`upload is ${total} bytes; limit is ${ctx.config.maxUploadBytes}`, 'files');
  return decoded;
}

/** What every version must look like: one file for kind `file`, else the entry file. */
function checkShape(kind: Artifact['kind'], paths: string[]) {
  if (paths.length > MAX_FILES) throw new InvalidInput(`a version holds at most ${MAX_FILES} files`, 'files');
  if (kind === 'file') {
    if (paths.length !== 1) throw new InvalidInput('a file artifact holds exactly one file', 'files');
  } else if (!paths.includes(entryPath(kind, []))) {
    throw new InvalidInput(`${kind} artifact needs an ${entryPath(kind, [])} entry file`, 'files');
  }
}

/**
 * Awaits the publish (`committed`), then re-writes any of these contents a concurrent GC marked for deletion: on a
 * store whose delete races puts (S3), GC may have deleted the object between this publish's put and its commit (the
 * `blob_deletions` protocol in src/jobs/gc.ts). Costs one query per publish on such stores, nothing elsewhere.
 */
async function keepStored<T>(ctx: Ctx, decoded: { bytes: Uint8Array; sha256?: string }[], files: FileMeta[], committed: Promise<T>): Promise<T> {
  const result = await committed;
  if (!ctx.blobs.racyDelete || !files.length) return result;
  const bytesOf = new Map(files.map((f, i) => [f.sha256, decoded[i].bytes]));
  const marked = await inChunks([...bytesOf.keys()], (chunk) => ctx.db.selectFrom('blob_deletions').select('sha256').where('sha256', 'in', chunk).execute());
  for (const { sha256 } of marked) await ctx.blobs.put(bytesOf.get(sha256)!);
  return result;
}

const STORE_CONCURRENCY = 16; // a 10 000-file site must not open 10 000 files (EMFILE) or send 10 000 PUTs at once

async function storeFiles(ctx: Ctx, decoded: { path: string; bytes: Uint8Array; sha256?: string }[]): Promise<FileMeta[]> {
  // Blobs first, DB second: a crash leaves only unreferenced blobs (GC'd later), never a version pointing at nothing.
  // Contents read from the store (staged uploads) aren't re-written: the upload keeps them from GC until the version
  // that references them commits.
  return mapLimit(decoded, STORE_CONCURRENCY, async (d) => ({
    path: d.path, contentType: contentTypeFor(d.path), size: d.bytes.byteLength, sha256: d.sha256 ?? await ctx.blobs.put(d.bytes),
  }));
}

async function upsertSearchIndex(trx: Transaction<DB>, artifactId: string, versionId: string, bodyText: string, now: string): Promise<void> {
  await trx.insertInto('artifact_search')
    .values({ artifact_id: artifactId, version_id: versionId, body_text: bodyText, updated_at: now })
    .onConflict((oc) => oc.column('artifact_id').doUpdateSet({ version_id: versionId, body_text: bodyText, updated_at: now }))
    .execute();
}

/** All publish-time input checks that need no DB. Callers with side effects (e.g. creating a project) run this first. */
export function validateArtifactInput(ctx: Ctx, input: { title: string; kind: Artifact['kind']; files: FileInput[] }) {
  const title = input.title.trim();
  if (!title) throw new InvalidInput('title required', 'title');
  if (input.kind !== 'html' && input.kind !== 'markdown' && input.kind !== 'file') throw new InvalidInput('kind must be html, markdown or file', 'kind');
  return { title, decoded: decodeFiles(ctx, input.kind, input.files) };
}

export async function publishArtifact(
  ctx: Ctx, actor: Actor,
  input: { entityId: string; projectId?: string; folderId?: string; title: string; kind: Artifact['kind']; files: FileInput[]; message?: string; onCommit?: OnCommit },
): Promise<{ artifact: Artifact; version: Version }> {
  let projectId = input.projectId;
  if (input.folderId) {
    // Editor on the folder is enough: someone shared on a folder publishes into it without seeing its project.
    const f = await destinationFolder(ctx, actor, input.folderId, input.projectId);
    if (f.entity_id !== input.entityId) throw new InvalidInput('folder belongs to a different entity', 'folder');
    projectId = f.project_id;
    await assertProjectActive(ctx.db, projectId);
  } else if (projectId) {
    await requireRole(ctx, actor, { type: 'project', id: projectId }, 'editor');
    const p = await ctx.db.selectFrom('projects').select('entity_id').where('id', '=', projectId).executeTakeFirstOrThrow();
    if (p.entity_id !== input.entityId) throw new InvalidInput('project belongs to a different entity', 'project');
    await assertProjectActive(ctx.db, projectId);
  } else {
    await requireEntityCreator(ctx, actor, input.entityId);
  }
  const { title, decoded } = validateArtifactInput(ctx, input);
  const bodyText = extractSearchText(input.kind, decoded);
  const files = await storeFiles(ctx, decoded);

  const now = new Date().toISOString();
  const artifactId = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  // Two publishes of the same title can pick the same free slug: the loser retries and gets the next one.
  return keepStored(ctx, decoded, files, retryOnUnique(() => ctx.db.transaction().execute(async (trx) => {
    // Lock order everywhere: folder → artifact → project. The checks above were outside the transaction.
    await assertFolderLiveLocked(trx, input.folderId ?? null);
    await assertProjectActiveLocked(trx, projectId ?? null);
    const slug = await uniqueSlug(slugify(title), async (s) =>
      !!(await trx.selectFrom('artifacts').select('id').where('entity_id', '=', input.entityId).where('slug', '=', s).executeTakeFirst()));
    const artifact: Artifact = {
      id: artifactId, entity_id: input.entityId, project_id: projectId ?? null, folder_id: input.folderId ?? null, deleted_with: null, slug, title, kind: input.kind,
      created_by: actor.userId, current_version_id: versionId, created_at: now, updated_at: now, deleted_at: null,
    };
    const version: Version = { id: versionId, artifact_id: artifactId, number: 1, created_by_user: actor.userId, created_by_token: actor.tokenId ?? null, message: input.message ?? null, created_at: now };
    await trx.insertInto('artifacts').values(artifact).execute();
    await trx.insertInto('versions').values(version).execute();
    await trx.insertInto('version_files').values(files.map((f) => ({ version_id: versionId, path: f.path, blob_sha256: f.sha256, size: f.size, content_type: f.contentType }))).execute();
    await upsertSearchIndex(trx, artifactId, versionId, bodyText, now);
    if (!projectId) {
      await trx.insertInto('share_members').values({ target_type: 'artifact', target_id: artifactId, user_id: actor.userId, role: 'owner', source: 'direct', created_at: now }).execute();
    }
    count('versions', { kind: 'publish' });
    await recordAudit(ctx, { actor, action: 'artifact.published', targetType: 'artifact', targetId: artifactId, entityId: input.entityId, metadata: { version: 1, files: files.length } }, trx);
    await input.onCommit?.(trx, { artifactId, version: 1 });
    return { artifact, version };
  })));
}

/** A partial update's base version is no longer the latest (see updateArtifact). */
class BaseMoved extends Conflict {
  constructor(current: number) { super(`artifact changed while updating (now v${current}): send the update again`); }
}

/** Appends a version (the only writer after publish). Touching the artifact row first takes a row lock on postgres
 * (sqlite serializes writers), so concurrent writers queue here: max(number)+1 is gapless and expectedVersion is race-free. */
async function insertVersion(
  ctx: Ctx, actor: Actor,
  input: { artifactId: string; entityId: string; files: FileMeta[]; bodyText: string; message: string | null; expectedVersion?: number; baseVersion?: number; audit?: Record<string, unknown>; onCommit?: OnCommit },
): Promise<Version> {
  const now = new Date().toISOString();
  return ctx.db.transaction().execute(async (trx) => {
    await trx.updateTable('artifacts').set({ updated_at: now }).where('id', '=', input.artifactId).execute();
    const { project_id } = await trx.selectFrom('artifacts').select('project_id').where('id', '=', input.artifactId).executeTakeFirstOrThrow();
    await assertProjectActiveLocked(trx, project_id); // project row locked too: an archive and this version can't interleave
    const { max } = await trx.selectFrom('versions').select(sql<number>`coalesce(max(number), 0)`.as('max')).where('artifact_id', '=', input.artifactId).executeTakeFirstOrThrow();
    const current = Number(max);
    if (input.expectedVersion !== undefined && input.expectedVersion !== current) throw new Conflict(`artifact is at v${current}, not v${input.expectedVersion}`);
    // A partial update was merged onto v<base>: a version published since would be silently undone.
    if (input.baseVersion !== undefined && input.baseVersion !== current) throw new BaseMoved(current);
    const version: Version = { id: crypto.randomUUID(), artifact_id: input.artifactId, number: current + 1, created_by_user: actor.userId, created_by_token: actor.tokenId ?? null, message: input.message, created_at: now };
    await trx.insertInto('versions').values(version).execute();
    await trx.insertInto('version_files').values(input.files.map((f) => ({ version_id: version.id, path: f.path, blob_sha256: f.sha256, size: f.size, content_type: f.contentType }))).execute();
    await trx.updateTable('artifacts').set({ current_version_id: version.id }).where('id', '=', input.artifactId).execute();
    await upsertSearchIndex(trx, input.artifactId, version.id, input.bodyText, now);
    count('versions', { kind: 'update' });
    await recordAudit(ctx, { actor, action: 'artifact.versioned', targetType: 'artifact', targetId: input.artifactId, entityId: input.entityId, metadata: { version: version.number, files: input.files.length, ...input.audit } }, trx);
    await input.onCommit?.(trx, { artifactId: input.artifactId, version: version.number });
    return version;
  });
}

/**
 * New version. `partial`: start from the current version's files — sent files replace or add paths, `remove` drops
 * paths, the rest is kept (same blobs, nothing re-sent). The entry-file / one-file rules apply to the merged result.
 */
export async function updateArtifact(ctx: Ctx, actor: Actor, input: {
  artifactId: string; files: FileInput[]; partial?: boolean; remove?: string[]; message?: string; expectedVersion?: number; onCommit?: OnCommit;
}): Promise<Version> {
  await requireRole(ctx, actor, { type: 'artifact', id: input.artifactId }, 'editor');
  const art = await ctx.db.selectFrom('artifacts').select(['kind', 'entity_id']).where('id', '=', input.artifactId).executeTakeFirstOrThrow();
  const common = { artifactId: input.artifactId, entityId: art.entity_id, message: input.message ?? null, expectedVersion: input.expectedVersion, onCommit: input.onCommit };
  if (!input.partial) {
    if (input.remove?.length) throw new InvalidInput('remove needs partial: a full update already drops every file it does not send', 'remove');
    const decoded = decodeFiles(ctx, art.kind, input.files);
    const bodyText = extractSearchText(art.kind, decoded);
    const files = await storeFiles(ctx, decoded);
    return keepStored(ctx, decoded, files, insertVersion(ctx, actor, { ...common, files, bodyText }));
  }

  const decoded = decodeSent(ctx, art.kind, input.files);
  const sent = new Set(decoded.map((d) => d.path));
  // Removals name stored paths (an older version may hold capitals): matched exactly or folded, below.
  const removeAsked = (input.remove ?? []).map((p) => checkFilePath(p, { anyExtension: art.kind === 'file' }));
  for (const p of removeAsked) if (sent.has(foldPath(p))) throw new InvalidInput(`${p} is both sent and removed`, 'remove');
  if (!decoded.length && !removeAsked.length) throw new InvalidInput('nothing to change: send files or name paths to remove', 'files');
  const stored = await storeFiles(ctx, decoded);
  // Merged onto the version current right now; if another version lands first, insertVersion refuses and (unless the
  // caller pinned expectedVersion, which then fails on its own) the merge is redone on the newer version.
  for (let attempt = 1; ; attempt++) {
    const { artifact, version, files: base } = await getArtifact(ctx, actor, { artifactId: input.artifactId });
    if (input.expectedVersion !== undefined && input.expectedVersion !== version.number) throw new Conflict(`artifact is at v${version.number}, not v${input.expectedVersion}`);
    const remove = new Set(removeAsked.map((p) => {
      const hit = pickPath(base.map((f) => f.path), p);
      if (!hit) throw new InvalidInput(`cannot remove ${p}: not in v${version.number}`, 'remove');
      return hit;
    }));
    // A sent file replaces the stored one of the same folded path (e.g. an older `Data.json`).
    const kept = base.filter((f) => !sent.has(foldPath(f.path)) && !remove.has(f.path));
    const files = [...kept, ...stored].sort((a, b) => a.path.localeCompare(b.path));
    checkShape(artifact.kind, files.map((f) => f.path));
    const keptText = await Promise.all(kept.filter((f) => isTextPath(f.path)).map(async (f) => {
      const bytes = await ctx.blobs.get(f.sha256);
      if (!bytes) throw new Error(`blob ${f.sha256} missing from storage`);
      return { path: f.path, bytes };
    }));
    const bodyText = extractSearchText(art.kind, [...keptText, ...decoded].sort((a, b) => a.path.localeCompare(b.path)));
    try {
      return await keepStored(ctx, decoded, stored, insertVersion(ctx, actor, { ...common, files, bodyText, baseVersion: version.number, audit: { partial: { sent: decoded.length, removed: remove.size } } }));
    } catch (e) {
      if (!(e instanceof BaseMoved) || attempt >= 3) throw e;
    }
  }
}

/** "Make current": a new version with an old version's files (same blobs, nothing re-uploaded). History is never rewritten. */
export async function restoreVersion(ctx: Ctx, actor: Actor, input: { artifactId: string; version: number; expectedVersion?: number }): Promise<Version> {
  await requireRole(ctx, actor, { type: 'artifact', id: input.artifactId }, 'editor');
  const { artifact, version, files } = await getArtifact(ctx, actor, { artifactId: input.artifactId, version: input.version });
  if (version.id === artifact.current_version_id) throw new InvalidInput(`v${version.number} is already the current version`, 'version');
  const decoded = await Promise.all(files.filter((f) => isTextPath(f.path)).map(async (f) => {
    const bytes = await ctx.blobs.get(f.sha256);
    if (!bytes) throw new Error(`blob ${f.sha256} missing from storage`);
    return { path: f.path, bytes };
  }));
  return insertVersion(ctx, actor, {
    artifactId: artifact.id, entityId: artifact.entity_id, files, bodyText: extractSearchText(artifact.kind, decoded),
    message: `Restored from v${version.number}`, expectedVersion: input.expectedVersion, audit: { restored_from: version.number },
  });
}

/** Every version of an artifact, newest first (viewer+). */
export async function listVersions(ctx: Ctx, actor: Actor, input: { artifactId: string }): Promise<{ number: number; created_at: string; author: string; message: string | null; files: number }[]> {
  await requireRole(ctx, actor, { type: 'artifact', id: input.artifactId }, 'viewer');
  const rows = await ctx.db.selectFrom('versions as v').innerJoin('users as u', 'u.id', 'v.created_by_user')
    .select((eb) => ['v.number', 'v.message', 'v.created_at', 'u.name as author',
      eb.selectFrom('version_files as f').select(eb.fn.countAll().as('n')).whereRef('f.version_id', '=', 'v.id').as('files')])
    .where('v.artifact_id', '=', input.artifactId).orderBy('v.number', 'desc').execute();
  return rows.map((r) => ({ number: Number(r.number), created_at: r.created_at, author: r.author, message: r.message, files: Number(r.files) }));
}

export async function getArtifact(ctx: Ctx, actor: Actor, input: { artifactId: string; version?: number }): Promise<{ artifact: Artifact; version: Version; files: FileMeta[] }> {
  await requireRole(ctx, actor, { type: 'artifact', id: input.artifactId }, 'viewer');
  const row = await ctx.db.selectFrom('artifacts').selectAll().where('id', '=', input.artifactId).executeTakeFirstOrThrow();
  const artifact = { ...row, project_id: await visibleProjectId(ctx, actor, row.project_id), folder_id: await visibleFolderId(ctx, actor, row.folder_id) };
  let q = ctx.db.selectFrom('versions').selectAll().where('artifact_id', '=', input.artifactId);
  q = input.version === undefined ? q.where('id', '=', artifact.current_version_id!) : q.where('number', '=', input.version);
  const version = await q.executeTakeFirst();
  if (!version) throw new NotFound('version');
  const files = await ctx.db.selectFrom('version_files').select(['path', 'content_type', 'size', 'blob_sha256']).where('version_id', '=', version.id).orderBy('path').execute();
  return { artifact, version, files: files.map((f) => ({ path: f.path, contentType: f.content_type, size: Number(f.size), sha256: f.blob_sha256 })) };
}

export async function readArtifactFile(ctx: Ctx, actor: Actor, input: { artifactId: string; version?: number; path: string }): Promise<{ bytes: Uint8Array; contentType: string }> {
  const { files } = await getArtifact(ctx, actor, input);
  const path = pickPath(files.map((x) => x.path), input.path);
  const f = files.find((x) => x.path === path);
  if (!f) throw new NotFound('file');
  const bytes = await ctx.blobs.get(f.sha256);
  if (!bytes) throw new Error(`blob ${f.sha256} missing from storage`);
  return { bytes, contentType: f.contentType };
}

/** A version as one download (viewer+): a single file as itself, several files as a ZIP keeping their paths. */
export async function downloadVersion(ctx: Ctx, actor: Actor, input: { artifactId: string; version?: number }): Promise<{ filename: string; contentType: string; bytes: Uint8Array }> {
  const { artifact, version, files } = await getArtifact(ctx, actor, input);
  const read = async (f: FileMeta) => {
    const bytes = await ctx.blobs.get(f.sha256);
    if (!bytes) throw new Error(`blob ${f.sha256} missing from storage`);
    return bytes;
  };
  const base = `${artifact.slug}-v${version.number}`;
  if (files.length === 1) {
    const ext = /\.[A-Za-z0-9]+$/.exec(files[0].path)?.[0] ?? '';
    return { filename: `${base}${ext}`, contentType: files[0].contentType, bytes: await read(files[0]) };
  }
  const entries = await Promise.all(files.map(async (f) => ({ path: f.path, bytes: await read(f), mtime: new Date(version.created_at) })));
  return { filename: `${base}.zip`, contentType: 'application/zip', bytes: await zip(entries) };
}

/**
 * Artifacts the actor can view. Mirrors effectiveRole's rules in SQL; project_id / folder_id are null where the
 * project / folder is hidden. `folderId`: only artifacts filed directly in that folder; `projectId` without it: the
 * whole project (`rootOnly`: just the ones at its root).
 */
export async function listArtifacts(ctx: Ctx, actor: Actor, input: { entityId?: string; projectId?: string; folderId?: string; rootOnly?: boolean }): Promise<ArtifactSummary[]> {
  const user = await ctx.db.selectFrom('users').select('status').where('id', '=', actor.userId).executeTakeFirst();
  if (!user || user.status !== 'active') return [];
  const admin = await isInstanceAdmin(ctx, actor.userId);
  let q = ctx.db.selectFrom('artifacts as a')
    .select(['a.id', 'a.entity_id', 'a.project_id', 'a.folder_id', 'a.slug', 'a.title', 'a.kind', 'a.updated_at'])
    .where('a.deleted_at', 'is', null);
  if (input.entityId) q = q.where('a.entity_id', '=', input.entityId);
  if (input.projectId) {
    if (!(await visibleProjectId(ctx, actor, input.projectId))) return [];
    q = q.where('a.project_id', '=', input.projectId);
    if (input.rootOnly) q = q.where('a.folder_id', 'is', null);
  }
  if (input.folderId) {
    if (!(await visibleFolderId(ctx, actor, input.folderId))) return [];
    q = q.where('a.folder_id', '=', input.folderId);
  }
  if (actor.tokenEntityId) q = q.where('a.entity_id', '=', actor.tokenEntityId);
  if (actor.tokenProjectId) q = q.where('a.project_id', '=', actor.tokenProjectId);
  if (!admin) {
    q = q.where((eb) => eb.or([
      eb.exists(eb.selectFrom('entity_members as em').select('em.user_id')
        .whereRef('em.entity_id', '=', 'a.entity_id').where('em.user_id', '=', actor.userId).where('em.role', '=', 'admin')),
      eb.exists(eb.selectFrom('share_members as s').select('s.user_id').where('s.user_id', '=', actor.userId)
        .where((e2) => e2.or([
          e2.and([e2('s.target_type', '=', 'project'), e2('s.target_id', '=', e2.ref('a.project_id'))]),
          // The artifact's folder or that folder's parent.
          e2.and([e2('s.target_type', '=', 'folder'), e2.or([
            e2('s.target_id', '=', e2.ref('a.folder_id')),
            e2('s.target_id', 'in', e2.selectFrom('folders as pf').select('pf.parent_id').whereRef('pf.id', '=', 'a.folder_id')),
          ])]),
          e2.and([e2('s.target_type', '=', 'artifact'), e2('s.target_id', '=', e2.ref('a.id'))]),
        ]))),
    ]));
  }
  const rows = await q.orderBy('a.updated_at', 'desc').execute();
  // ponytail: one access check per distinct project / folder; fine for one entity's listing, fold into SQL if it shows up.
  const visible = new Map<string, string | null>();
  for (const r of rows) {
    if (r.project_id && !visible.has(r.project_id)) visible.set(r.project_id, await visibleProjectId(ctx, actor, r.project_id));
  }
  const folders = new Map<string, string | null>();
  for (const r of rows) {
    if (!r.folder_id || folders.has(r.folder_id)) continue;
    // A visible project shows all its folders; otherwise check the folder itself.
    folders.set(r.folder_id, visible.get(r.project_id!) ? r.folder_id : await visibleFolderId(ctx, actor, r.folder_id));
  }
  return rows.map((r) => ({ ...r, project_id: r.project_id ? visible.get(r.project_id)! : null, folder_id: r.folder_id ? folders.get(r.folder_id)! : null }));
}

/** Version count per artifact id. Callers pass ids they already listed through listArtifacts (access-checked). */
export async function countVersions(ctx: Ctx, artifactIds: string[]): Promise<Map<string, number>> {
  if (!artifactIds.length) return new Map();
  const rows = await ctx.db.selectFrom('versions').select(['artifact_id', (eb) => eb.fn.countAll().as('n')])
    .where('artifact_id', 'in', artifactIds).groupBy('artifact_id').execute();
  return new Map(rows.map((r) => [r.artifact_id, Number(r.n)]));
}

const RESTORE_WINDOW_MS = 30 * 24 * 3600_000;

/** Soft delete (owner or entity admin). Blobs stay until GC purges the artifact after the restore window. */
export async function deleteArtifact(ctx: Ctx, actor: Actor, artifactId: string): Promise<void> {
  await requireRole(ctx, actor, { type: 'artifact', id: artifactId }, 'owner');
  const art = await ctx.db.selectFrom('artifacts').select('entity_id').where('id', '=', artifactId).executeTakeFirstOrThrow();
  await ctx.db.transaction().execute(async (trx) => {
    await trx.updateTable('artifacts').set({ deleted_at: new Date().toISOString(), deleted_with: null }).where('id', '=', artifactId).where('deleted_at', 'is', null).execute();
    await recordAudit(ctx, { actor, action: 'artifact.deleted', targetType: 'artifact', targetId: artifactId, entityId: art.entity_id }, trx);
  });
}

export async function restoreArtifact(ctx: Ctx, actor: Actor, artifactId: string): Promise<void> {
  const art = await ctx.db.selectFrom('artifacts').select(['entity_id', 'deleted_at']).where('id', '=', artifactId).executeTakeFirst();
  if (!art?.deleted_at || Date.now() - Date.parse(art.deleted_at) > RESTORE_WINDOW_MS) throw new NotFound('artifact');
  await requireRole(ctx, actor, { type: 'artifact', id: artifactId }, 'owner', { includeDeleted: true });
  await ctx.db.transaction().execute(async (trx) => {
    const { folder_id } = await trx.selectFrom('artifacts').select('folder_id').where('id', '=', artifactId).executeTakeFirstOrThrow();
    if (folder_id) {
      // Its folder must be live: restoring it elsewhere would change who can see it. Worded without "folder" (it may be hidden).
      await lockRow(trx, 'folders', folder_id);
      const f = await trx.selectFrom('folders').select('deleted_at').where('id', '=', folder_id).executeTakeFirst();
      if (f?.deleted_at) throw new Conflict('the place this artifact was in is deleted: restore that first');
    }
    await trx.updateTable('artifacts').set({ deleted_at: null, deleted_with: null }).where('id', '=', artifactId).execute();
    await recordAudit(ctx, { actor, action: 'artifact.restored', targetType: 'artifact', targetId: artifactId, entityId: art.entity_id }, trx);
  });
}

/** Deleted artifacts in an entity that the actor could restore (owner or entity admin), still inside the window. */
export async function listDeletedArtifacts(ctx: Ctx, actor: Actor, input: { entityId: string }): Promise<(ArtifactSummary & { deleted_at: string })[]> {
  const cutoff = new Date(Date.now() - RESTORE_WINDOW_MS).toISOString();
  const rows = await ctx.db.selectFrom('artifacts')
    .select(['id', 'entity_id', 'project_id', 'folder_id', 'slug', 'title', 'kind', 'updated_at', 'deleted_at'])
    // Artifacts deleted with a folder come back with it (listDeletedFolders), not one by one.
    .where('entity_id', '=', input.entityId).where('deleted_at', '>', cutoff).where('deleted_with', 'is', null).orderBy('deleted_at', 'desc').execute();
  const owned = await ownedArtifacts(ctx, actor, input.entityId, rows);
  return rows.filter((r) => owned.has(r.id)).map((r) => ({ ...r, deleted_at: r.deleted_at! }));
}

/**
 * Moves an artifact to another project (or out of projects), or to another folder of its project. Access follows the
 * location, so every move needs: owner on the artifact; owner on the project it leaves (if any) and on the folder it
 * leaves (if any); editor on where it lands (the target folder, else the target project). Same entity only.
 * Its own share list and group grants move with it. Project → loose: the creator becomes owner if still an active
 * entity member, else the mover. `toFolderId` omitted = the target project's root; `toProjectId` omitted with a
 * folder = that folder's project.
 */
export async function moveArtifact(ctx: Ctx, actor: Actor, input: { artifactId: string; toProjectId?: string | null; toFolderId?: string | null }): Promise<void> {
  await requireRole(ctx, actor, { type: 'artifact', id: input.artifactId }, 'owner');
  const art = await ctx.db.selectFrom('artifacts').select(['entity_id', 'project_id', 'folder_id', 'created_by']).where('id', '=', input.artifactId).executeTakeFirstOrThrow();
  const toFolderId = input.toFolderId ?? null;
  if (toFolderId && input.toProjectId === null) throw new InvalidInput('a folder is always inside a project', 'folder');
  if (!toFolderId && input.toProjectId === undefined) throw new InvalidInput('say where to move it', 'project');
  const dest = toFolderId ? await destinationFolder(ctx, actor, toFolderId, input.toProjectId) : null;
  const toProjectId = dest ? dest.project_id : input.toProjectId!;
  // Leaving a project needs owner on it; staying in it needs to see where it is (the project, or the folder it sits
  // in). Checked before the no-op return and worded without "project", so an artifact-only owner can't confirm the
  // hidden project: "no project" is a no-op (as for a loose artifact), anything else is refused alike.
  if (art.project_id) {
    const projectRole = await effectiveRole(ctx, actor, { type: 'project', id: art.project_id });
    if (projectRole !== 'owner') {
      const seesPlace = !!projectRole || !!(await visibleFolderId(ctx, actor, art.folder_id));
      if (!seesPlace && !toProjectId) return;
      if (!seesPlace || toProjectId !== art.project_id) throw new Forbidden('requires owner');
    }
  }
  if (art.project_id === toProjectId && art.folder_id === toFolderId) return;
  // Leaving a folder takes away its members' access: owner on it (same wording, it may be hidden).
  if (art.folder_id && art.folder_id !== toFolderId && (await effectiveRole(ctx, actor, { type: 'folder', id: art.folder_id })) !== 'owner') {
    throw new Forbidden('requires owner');
  }
  if (dest) {
    if (dest.entity_id !== art.entity_id) throw new InvalidInput('artifacts can only move within their entity', 'folder');
    await assertProjectActive(ctx.db, dest.project_id);
  } else if (toProjectId) {
    const target = await ctx.db.selectFrom('projects').select('entity_id').where('id', '=', toProjectId).executeTakeFirst();
    if (target && target.entity_id !== art.entity_id) throw new InvalidInput('artifacts can only move within their entity', 'project');
    await requireRole(ctx, actor, { type: 'project', id: toProjectId }, 'editor');
    await assertProjectActive(ctx.db, toProjectId);
  }
  let owner = art.created_by;
  if (!toProjectId) {
    // The creator only gets ownership back if they're still an active member of the entity — never a removed
    // member or an outside collaborator (spec §7.7: external collaborators can't be owners).
    const creator = await ctx.db.selectFrom('users').select('status').where('id', '=', art.created_by).executeTakeFirst();
    if (creator?.status !== 'active' || !(await isEntityMember(ctx, art.created_by, art.entity_id))) owner = actor.userId;
  }
  const now = new Date().toISOString();
  await ctx.db.transaction().execute(async (trx) => {
    await assertFolderLiveLocked(trx, toFolderId); // folder → artifact → project, the order every writer takes
    await lockRow(trx, 'artifacts', input.artifactId);
    if (toProjectId !== art.project_id) await assertProjectActiveLocked(trx, toProjectId); // re-checked under the project lock
    await trx.updateTable('artifacts').set({ project_id: toProjectId, folder_id: toFolderId, updated_at: now }).where('id', '=', input.artifactId).execute();
    if (!toProjectId) {
      await trx.insertInto('share_members').values({ target_type: 'artifact', target_id: input.artifactId, user_id: owner, role: 'owner', source: 'direct', created_at: now })
        .onConflict((oc) => oc.columns(['target_type', 'target_id', 'user_id']).doUpdateSet({ role: 'owner', source: 'direct' })).execute();
    }
    await recordAudit(ctx, {
      actor, action: 'artifact.moved', targetType: 'artifact', targetId: input.artifactId, entityId: art.entity_id,
      metadata: { from: art.project_id, to: toProjectId, fromFolder: art.folder_id, toFolder: toFolderId },
    }, trx);
  });
}
