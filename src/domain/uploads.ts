import crypto from 'node:crypto';
import type { Transaction } from 'kysely';
import { isUniqueViolation } from '@/db/errors';
import { insertIfAbsent } from '@/db/portable';
import type { DB } from '@/db/types';
import { requireEntityCreator, requireRole } from './access';
import { MAX_FILES, type FileInput, type OnCommit } from './artifacts';
import type { Actor, Ctx } from './ctx';
import { Conflict, Forbidden, InvalidInput, NotFound } from './errors';
import { entryPath, normalizeFilePath } from './paths';
import { assertProjectActive } from './projects';

/**
 * Staged uploads (large artifacts without one big JSON body):
 * 1. `beginUpload`: declare the files (path, sha256, size) and what to publish; answers which files to send.
 *    Only contents of the *target artifact's own versions* count as already there (real size known, checked):
 *    deduplicating against the whole store would let anyone probe whether some content exists on the server,
 *    and let a lying size bypass the upload cap.
 * 2. `putUploadFile`: the bytes of one declared sha256 (raw HTTP PUT, or base64 through MCP), checked against it.
 * 3. `claimUpload` → the caller publishes with `onCommit: commitHook(id)`, which marks the upload committed inside
 *    the publishing transaction → `finishUpload` stores the full result. A repeated commit returns that result; a
 *    failure before the publish committed reopens the upload (`releaseUpload`); nothing after it ever does.
 * An idempotency key makes begin repeatable (same key + same request → same upload).
 */
export type StagedFile = { path: string; sha256: string; size: number };
export type UploadTarget =
  | { mode: 'publish'; entityId: string; projectId?: string; folderId?: string; kind: 'html' | 'markdown' | 'file' }
  | { mode: 'update'; artifactId: string; kind: 'html' | 'markdown' | 'file'; partial?: boolean };

const TTL_MS = 24 * 3600_000;
const STALE_CLAIM_MS = 10 * 60_000; // a commit that took longer than this died (the publish itself takes seconds)
const MAX_OPEN_PER_USER = 20;
const SHA = /^[0-9a-f]{64}$/;

function checkFiles(ctx: Ctx, target: UploadTarget, files: StagedFile[]): StagedFile[] {
  const kind = target.kind;
  if (!Array.isArray(files) || !files.length) throw new InvalidInput('at least one file required', 'files');
  if (files.length > MAX_FILES) throw new InvalidInput(`at most ${MAX_FILES} files`, 'files');
  const seen = new Set<string>();
  let total = 0;
  const out = files.map((f) => {
    const path = normalizeFilePath(String(f?.path ?? ''), { anyExtension: kind === 'file' });
    if (seen.has(path)) throw new InvalidInput(`duplicate file path ${path}`, 'files');
    seen.add(path);
    const sha256 = String(f?.sha256 ?? '').toLowerCase();
    if (!SHA.test(sha256)) throw new InvalidInput(`file ${path}: sha256 must be 64 hex characters`, 'files');
    if (!Number.isSafeInteger(f?.size) || f.size < 0) throw new InvalidInput(`file ${path}: size must be a whole number of bytes`, 'files');
    total += f.size;
    return { path, sha256, size: f.size };
  });
  if (total > ctx.config.maxUploadBytes) throw new InvalidInput(`upload is ${total} bytes; limit is ${ctx.config.maxUploadBytes}`, 'files');
  if (target.mode === 'update' && target.partial) return out; // the merged version is checked at commit
  if (kind === 'file' && out.length !== 1) throw new InvalidInput('a file artifact holds exactly one file', 'files');
  if (kind !== 'file' && !seen.has(entryPath(kind, []))) throw new InvalidInput(`${kind} artifact needs an ${entryPath(kind, [])} entry file`, 'files');
  return out;
}

async function authorize(ctx: Ctx, actor: Actor, t: UploadTarget): Promise<void> {
  if (actor.tokenScope === 'read') throw new Forbidden('this token is read-only');
  if (t.mode === 'update') {
    await requireRole(ctx, actor, { type: 'artifact', id: t.artifactId }, 'editor');
    const a = await ctx.db.selectFrom('artifacts').select('project_id').where('id', '=', t.artifactId).executeTakeFirst();
    if (a?.project_id) await assertProjectActive(ctx.db, a.project_id);
  } else if (t.folderId) {
    await requireRole(ctx, actor, { type: 'folder', id: t.folderId }, 'editor');
    const f = await ctx.db.selectFrom('folders').select('project_id').where('id', '=', t.folderId).executeTakeFirstOrThrow();
    await assertProjectActive(ctx.db, f.project_id);
  } else if (t.projectId) {
    await requireRole(ctx, actor, { type: 'project', id: t.projectId }, 'editor');
    await assertProjectActive(ctx.db, t.projectId);
  } else {
    await requireEntityCreator(ctx, actor, t.entityId);
  }
}

const stableJson = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(stableJson).join(',')}]`
    : v && typeof v === 'object' ? `{${Object.keys(v).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`).join(',')}}`
      : JSON.stringify(v);

/** Contents the server may skip: the target artifact's own files (any version), with their real sizes. */
async function knownSizes(ctx: Ctx, t: UploadTarget): Promise<Map<string, number>> {
  if (t.mode !== 'update') return new Map();
  const rows = await ctx.db.selectFrom('version_files as f').innerJoin('versions as v', 'v.id', 'f.version_id')
    .select(['f.blob_sha256', 'f.size']).where('v.artifact_id', '=', t.artifactId).execute();
  return new Map(rows.map((r) => [r.blob_sha256, Number(r.size)]));
}

/** Contents already sent to this upload (PUT / upload_file). */
async function receivedShas(ctx: Ctx, uploadId: string): Promise<Set<string>> {
  const rows = await ctx.db.selectFrom('upload_received').select('sha256').where('upload_id', '=', uploadId).execute();
  return new Set(rows.map((r) => r.sha256));
}

async function missingOf(ctx: Ctx, t: UploadTarget, files: StagedFile[], received = new Set<string>()): Promise<StagedFile[]> {
  const known = await knownSizes(ctx, t);
  for (const f of files) {
    const size = known.get(f.sha256);
    if (size !== undefined && size !== f.size) throw new InvalidInput(`file ${f.path}: this content is ${size} bytes, not ${f.size}`, 'files');
  }
  return files.filter((f) => !known.has(f.sha256) && !received.has(f.sha256));
}

export async function beginUpload(
  ctx: Ctx, actor: Actor,
  input: { target: UploadTarget; request: Record<string, unknown>; files: StagedFile[]; idempotencyKey?: string },
): Promise<{ uploadId: string; missing: StagedFile[]; expiresAt: string; reused: boolean }> {
  await authorize(ctx, actor, input.target);
  const files = checkFiles(ctx, input.target, input.files);
  const key = input.idempotencyKey;
  if (key !== undefined && !/^[\x21-\x7e]{8,128}$/.test(key)) throw new InvalidInput('idempotency key must be 8-128 printable characters', 'idempotency_key');
  // What the client asked for (not what it resolved to: a project created meanwhile must not make a retry "different").
  const requestHash = crypto.createHash('sha256').update(stableJson({ mode: input.target.mode, request: input.request, files })).digest('hex');
  const now = Date.now();
  if (key) {
    const old = await ctx.db.selectFrom('uploads').selectAll().where('user_id', '=', actor.userId).where('idem_key', '=', key).executeTakeFirst();
    if (old) {
      if (old.request_hash !== requestHash) throw new Conflict('idempotency key was already used for a different upload');
      if (old.status === 'open' && Date.parse(old.expires_at) <= now) {
        await ctx.db.deleteFrom('uploads').where('id', '=', old.id).where('status', '=', 'open').execute(); // expired: start over under the same key
      } else {
        return { uploadId: old.id, missing: old.status === 'open' ? await missingOf(ctx, input.target, JSON.parse(old.files), await receivedShas(ctx, old.id)) : [], expiresAt: old.expires_at, reused: true };
      }
    }
  }
  const openCount = async () => Number((await ctx.db.selectFrom('uploads').select((eb) => eb.fn.countAll<number>().as('n'))
    .where('user_id', '=', actor.userId).where('status', '!=', 'committed').where('expires_at', '>', new Date(now).toISOString()).executeTakeFirstOrThrow()).n);
  const tooMany = new Conflict(`you have ${MAX_OPEN_PER_USER} unfinished uploads: commit them or wait for them to expire (24 h)`);
  if ((await openCount()) >= MAX_OPEN_PER_USER) throw tooMany;
  const missing = await missingOf(ctx, input.target, files);
  const id = `up_${crypto.randomBytes(16).toString('base64url')}`;
  const expiresAt = new Date(now + TTL_MS).toISOString();
  try {
    await ctx.db.insertInto('uploads').values({
      id, user_id: actor.userId, idem_key: key ?? null, request_hash: requestHash, target: JSON.stringify({ target: input.target, request: input.request }),
      files: JSON.stringify(files), status: 'open', result: null, claimed_at: null, created_at: new Date(now).toISOString(), expires_at: expiresAt,
    }).execute();
  } catch (e) {
    if (key && isUniqueViolation(e)) return beginUpload(ctx, actor, input); // a concurrent begin with the same key won: answer like a retry
    throw e;
  }
  // Insert, then count (like dbRateLimiter): concurrent begins all see each other, so a burst is over-refused, never over-allowed.
  if ((await openCount()) > MAX_OPEN_PER_USER) {
    await ctx.db.deleteFrom('uploads').where('id', '=', id).execute();
    throw tooMany;
  }
  return { uploadId: id, missing, expiresAt, reused: false };
}

/** Uploads are private to the user who began them: anyone else gets NotFound. */
async function loadOwn(ctx: Ctx, actor: Actor, uploadId: string) {
  const u = typeof uploadId === 'string' ? await ctx.db.selectFrom('uploads').selectAll().where('id', '=', uploadId).executeTakeFirst() : undefined;
  if (!u || u.user_id !== actor.userId) throw new NotFound('upload');
  return u;
}

/** For PUT: refuse early (before reading the body) and give the byte cap for this sha. */
export async function uploadFileLimit(ctx: Ctx, actor: Actor, uploadId: string, sha256: string): Promise<number> {
  if (actor.tokenScope === 'read') throw new Forbidden('this token is read-only');
  const u = await loadOwn(ctx, actor, uploadId);
  if (u.status !== 'open') throw new Conflict(`upload is ${u.status}`);
  if (Date.parse(u.expires_at) <= Date.now()) throw new Conflict('upload expired: begin a new one');
  const f = (JSON.parse(u.files) as StagedFile[]).find((x) => x.sha256 === String(sha256).toLowerCase());
  if (!f) throw new InvalidInput('this sha256 is not one of the upload\'s files', 'sha256');
  return f.size;
}

export async function putUploadFile(ctx: Ctx, actor: Actor, input: { uploadId: string; sha256: string; bytes: Uint8Array }): Promise<{ sha256: string; size: number }> {
  const size = await uploadFileLimit(ctx, actor, input.uploadId, input.sha256);
  const sha = String(input.sha256).toLowerCase();
  if (input.bytes.byteLength !== size) throw new InvalidInput(`expected ${size} bytes, got ${input.bytes.byteLength}`, 'size');
  const actual = crypto.createHash('sha256').update(input.bytes).digest('hex');
  if (actual !== sha) throw new InvalidInput(`content hashes to ${actual}, not ${sha}`, 'sha256');
  await ctx.blobs.put(input.bytes);
  await insertIfAbsent(ctx.db, ctx.db.insertInto('upload_received').values({ upload_id: input.uploadId, sha256: sha }), ['upload_id', 'sha256']);
  return { sha256: sha, size };
}

/**
 * Starts a commit. Returns `{ done }` when it already happened (repeat → same answer), else the stored request and
 * the files as bytes. Exactly one caller holds the claim; a claim older than 10 minutes belonged to a commit that
 * died before publishing (a publish marks the upload committed in its own transaction) and is taken over.
 */
export async function claimUpload(ctx: Ctx, actor: Actor, uploadId: string): Promise<
  { done: Record<string, unknown> } | { target: UploadTarget; request: Record<string, unknown>; files: FileInput[] }
> {
  if (actor.tokenScope === 'read') throw new Forbidden('this token is read-only');
  const u = await loadOwn(ctx, actor, uploadId);
  const { target, request } = JSON.parse(u.target) as { target: UploadTarget; request: Record<string, unknown> };
  if (u.status === 'committed') {
    await authorize(ctx, actor, target).catch((e) => { if (!(e instanceof Conflict)) throw e; }); // still allowed to see it (archived since is fine)
    return { done: JSON.parse(u.result ?? '{}') };
  }
  const now = Date.now();
  if (u.status === 'committing' && now - Date.parse(u.claimed_at ?? u.created_at) < STALE_CLAIM_MS) throw new Conflict('this upload is being committed right now');
  if (Date.parse(u.expires_at) <= now) throw new Conflict('upload expired: begin a new one');
  await authorize(ctx, actor, target); // access may have changed since begin
  const claimed = await ctx.db.updateTable('uploads').set({ status: 'committing', claimed_at: new Date(now).toISOString() })
    .where('id', '=', u.id).where('status', '=', u.status).where('claimed_at', u.claimed_at === null ? 'is' : '=', u.claimed_at).executeTakeFirst();
  if (Number(claimed.numUpdatedRows) !== 1) return claimUpload(ctx, actor, uploadId); // someone else moved it: report their state
  try {
    // Claimed first, read after: a losing concurrent commit never reads the files. Each content once, real sizes
    // counted against the cap (sizes were declared; contents of the artifact's own versions were never re-sent).
    // Only contents this upload received, or the target's own (same size): the store is shared by every tenant, so
    // taking any sha it holds would hand out other artifacts' bytes to whoever knows (or guesses) their hash.
    const staged = JSON.parse(u.files) as StagedFile[];
    const [received, known] = await Promise.all([receivedShas(ctx, u.id), knownSizes(ctx, target)]);
    const bytesOf = new Map<string, Uint8Array | null>();
    let total = 0;
    const files: FileInput[] = [];
    const missing: string[] = [];
    for (const f of staged) {
      if (!received.has(f.sha256) && known.get(f.sha256) !== f.size) { missing.push(f.path); continue; }
      if (!bytesOf.has(f.sha256)) bytesOf.set(f.sha256, await ctx.blobs.get(f.sha256));
      const bytes = bytesOf.get(f.sha256);
      if (!bytes || bytes.byteLength !== f.size) { missing.push(f.path); continue; }
      total += bytes.byteLength;
      if (total > ctx.config.maxUploadBytes) throw new InvalidInput(`upload is over ${ctx.config.maxUploadBytes} bytes`, 'files');
      files.push({ path: f.path, bytes, sha256: f.sha256 });
    }
    if (missing.length) throw new InvalidInput(`not uploaded yet: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ` and ${missing.length - 5} more` : ''}`, 'files');
    return { target, request, files };
  } catch (e) {
    await releaseUpload(ctx, uploadId);
    throw e;
  }
}

/** Pass to publishArtifact/updateArtifact: marks the upload committed in the same transaction as the new version. */
export function commitHook(uploadId: string): OnCommit {
  return async (trx: Transaction<DB>, p) => {
    const r = await trx.updateTable('uploads').set({ status: 'committed', result: JSON.stringify({ artifact_id: p.artifactId, version: p.version }) })
      .where('id', '=', uploadId).where('status', '=', 'committing').executeTakeFirst();
    if (Number(r.numUpdatedRows) !== 1) throw new Conflict('this upload was committed by another request'); // rolls the publish back
  };
}

/** Whether the publish went through (the hook ran in its transaction): then the upload must never reopen. */
export async function isCommitted(ctx: Ctx, uploadId: string): Promise<boolean> {
  const u = await ctx.db.selectFrom('uploads').select('status').where('id', '=', uploadId).executeTakeFirst();
  return u?.status === 'committed';
}

/** The full tool result (url, tags…) once known; the minimal one written by the hook stays if this never runs. */
export async function finishUpload(ctx: Ctx, uploadId: string, result: Record<string, unknown>): Promise<void> {
  await ctx.db.updateTable('uploads').set({ result: JSON.stringify(result) }).where('id', '=', uploadId).where('status', '=', 'committed').execute();
}

/** A failure before the publish committed leaves the upload open, so the client can fix it (or retry) and commit again. */
export async function releaseUpload(ctx: Ctx, uploadId: string): Promise<void> {
  await ctx.db.updateTable('uploads').set({ status: 'open', claimed_at: null }).where('id', '=', uploadId).where('status', '=', 'committing').execute();
}

/** For GC: contents staged by uploads that can still be committed (their blobs must survive the 1 h grace). */
export async function stagedShas(ctx: Ctx, now = Date.now()): Promise<Set<string>> {
  // ponytail: loads every open upload's file list (≤ 20 per user, ≤ 10 000 files each); a staged_files table if that grows.
  const rows = await ctx.db.selectFrom('uploads').select('files').where('status', '!=', 'committed').where('expires_at', '>', new Date(now).toISOString()).execute();
  return new Set(rows.flatMap((r) => (JSON.parse(r.files) as StagedFile[]).map((f) => f.sha256)));
}

/** GC: drop uploads a day past expiry (committed ones too: their result only matters for retries). */
export async function pruneUploads(ctx: Ctx, now = Date.now()): Promise<void> {
  await ctx.db.deleteFrom('uploads').where('expires_at', '<', new Date(now - 24 * 3600_000).toISOString()).execute();
}
