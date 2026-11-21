import crypto from 'node:crypto';
import { isUniqueViolation } from '@/db/errors';
import { requireEntityCreator, requireRole } from './access';
import type { FileInput } from './artifacts';
import type { Actor, Ctx } from './ctx';
import { Conflict, Forbidden, InvalidInput, NotFound } from './errors';
import { entryPath, normalizeFilePath } from './paths';

/**
 * Staged uploads (large artifacts without one big JSON body):
 * 1. `beginUpload`: declare the files (path, sha256, size) and what to publish; answers which contents the server
 *    doesn't have yet (content-addressed: unchanged files are never sent again).
 * 2. `putUploadFile`: the bytes of one declared sha256 (raw HTTP PUT, or base64 through MCP), checked against it.
 * 3. `claimUpload` → the caller publishes with `stagedFiles` → `finishUpload` stores the result; a repeated commit
 *    returns that result instead of publishing twice.
 * An idempotency key makes begin repeatable too (same key + same request → same upload).
 */
export type StagedFile = { path: string; sha256: string; size: number };
export type UploadTarget =
  | { mode: 'publish'; entityId: string; projectId?: string; kind: 'html' | 'markdown' | 'file' }
  | { mode: 'update'; artifactId: string; kind: 'html' | 'markdown' | 'file' };

const TTL_MS = 24 * 3600_000;
const SHA = /^[0-9a-f]{64}$/;
const MAX_FILES = 10_000;

function checkFiles(ctx: Ctx, kind: UploadTarget['kind'], files: StagedFile[]): StagedFile[] {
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
  if (kind === 'file' && out.length !== 1) throw new InvalidInput('a file artifact holds exactly one file', 'files');
  if (kind !== 'file' && !seen.has(entryPath(kind, []))) throw new InvalidInput(`${kind} artifact needs an ${entryPath(kind, [])} entry file`, 'files');
  return out;
}

async function authorize(ctx: Ctx, actor: Actor, t: UploadTarget): Promise<void> {
  if (actor.tokenScope === 'read') throw new Forbidden('this token is read-only');
  if (t.mode === 'update') await requireRole(ctx, actor, { type: 'artifact', id: t.artifactId }, 'editor');
  else if (t.projectId) await requireRole(ctx, actor, { type: 'project', id: t.projectId }, 'editor');
  else await requireEntityCreator(ctx, actor, t.entityId);
}

const stableJson = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(stableJson).join(',')}]`
    : v && typeof v === 'object' ? `{${Object.keys(v).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`).join(',')}}`
      : JSON.stringify(v);

export async function beginUpload(
  ctx: Ctx, actor: Actor,
  input: { target: UploadTarget; request: Record<string, unknown>; files: StagedFile[]; idempotencyKey?: string },
): Promise<{ uploadId: string; missing: StagedFile[]; expiresAt: string; reused: boolean }> {
  await authorize(ctx, actor, input.target);
  const files = checkFiles(ctx, input.target.kind, input.files);
  const key = input.idempotencyKey;
  if (key !== undefined && !/^[\x21-\x7e]{8,128}$/.test(key)) throw new InvalidInput('idempotency key must be 8-128 printable characters', 'idempotency_key');
  const requestHash = crypto.createHash('sha256').update(stableJson({ target: input.target, request: input.request, files })).digest('hex');
  const missingOf = async (fs: StagedFile[]) => {
    const out: StagedFile[] = [];
    const checked = new Map<string, boolean>();
    for (const f of fs) {
      if (!checked.has(f.sha256)) checked.set(f.sha256, await ctx.blobs.has(f.sha256));
      if (!checked.get(f.sha256)) out.push(f);
    }
    return out;
  };
  const now = Date.now();
  if (key) {
    const old = await ctx.db.selectFrom('uploads').selectAll().where('user_id', '=', actor.userId).where('idem_key', '=', key).executeTakeFirst();
    if (old) {
      if (old.request_hash !== requestHash) throw new Conflict('idempotency key was already used for a different upload');
      if (old.status !== 'committed' && Date.parse(old.expires_at) <= now) {
        await ctx.db.deleteFrom('uploads').where('id', '=', old.id).execute(); // expired: start over under the same key
      } else {
        return { uploadId: old.id, missing: old.status === 'committed' ? [] : await missingOf(JSON.parse(old.files)), expiresAt: old.expires_at, reused: true };
      }
    }
  }
  const id = `up_${crypto.randomBytes(16).toString('base64url')}`;
  const expiresAt = new Date(now + TTL_MS).toISOString();
  try {
    await ctx.db.insertInto('uploads').values({
      id, user_id: actor.userId, idem_key: key ?? null, request_hash: requestHash, target: JSON.stringify({ target: input.target, request: input.request }),
      files: JSON.stringify(files), status: 'open', result: null, created_at: new Date(now).toISOString(), expires_at: expiresAt,
    }).execute();
  } catch (e) {
    if (key && isUniqueViolation(e)) return beginUpload(ctx, actor, input); // a concurrent begin with the same key won: answer like a retry
    throw e;
  }
  return { uploadId: id, missing: await missingOf(files), expiresAt, reused: false };
}

/** Uploads are private to the user who began them: anyone else gets NotFound. */
async function loadOwn(ctx: Ctx, actor: Actor, uploadId: string) {
  const u = typeof uploadId === 'string' ? await ctx.db.selectFrom('uploads').selectAll().where('id', '=', uploadId).executeTakeFirst() : undefined;
  if (!u || u.user_id !== actor.userId) throw new NotFound('upload');
  return u;
}

export async function putUploadFile(ctx: Ctx, actor: Actor, input: { uploadId: string; sha256: string; bytes: Uint8Array }): Promise<{ sha256: string; size: number }> {
  if (actor.tokenScope === 'read') throw new Forbidden('this token is read-only');
  const u = await loadOwn(ctx, actor, input.uploadId);
  if (u.status !== 'open') throw new Conflict(`upload is ${u.status}`);
  if (Date.parse(u.expires_at) <= Date.now()) throw new Conflict('upload expired: begin a new one');
  const sha = String(input.sha256).toLowerCase();
  const declared = (JSON.parse(u.files) as StagedFile[]).find((f) => f.sha256 === sha);
  if (!declared) throw new InvalidInput('this sha256 is not one of the upload\'s files', 'sha256');
  if (input.bytes.byteLength !== declared.size) throw new InvalidInput(`expected ${declared.size} bytes, got ${input.bytes.byteLength}`, 'size');
  const actual = crypto.createHash('sha256').update(input.bytes).digest('hex');
  if (actual !== sha) throw new InvalidInput(`content hashes to ${actual}, not ${sha}`, 'sha256');
  await ctx.blobs.put(input.bytes);
  return { sha256: sha, size: declared.size };
}

/** The most bytes a PUT for this upload may carry (the largest declared file), for capping the body before reading it. */
export async function uploadFileLimit(ctx: Ctx, actor: Actor, uploadId: string, sha256: string): Promise<number> {
  const u = await loadOwn(ctx, actor, uploadId);
  const f = (JSON.parse(u.files) as StagedFile[]).find((x) => x.sha256 === String(sha256).toLowerCase());
  if (!f) throw new InvalidInput('this sha256 is not one of the upload\'s files', 'sha256');
  return f.size;
}

/**
 * Starts a commit. Returns `{ done }` when it already happened (repeat → same answer), else the stored request and
 * the files as bytes for `publishArtifact`/`updateArtifact`. Exactly one caller gets past this per upload.
 */
export async function claimUpload(ctx: Ctx, actor: Actor, uploadId: string): Promise<
  { done: Record<string, unknown> } | { target: UploadTarget; request: Record<string, unknown>; files: FileInput[] }
> {
  const u = await loadOwn(ctx, actor, uploadId);
  if (u.status === 'committed') return { done: JSON.parse(u.result ?? '{}') };
  if (u.status === 'committing') throw new Conflict('this upload is being committed right now');
  if (Date.parse(u.expires_at) <= Date.now()) throw new Conflict('upload expired: begin a new one');
  const { target, request } = JSON.parse(u.target) as { target: UploadTarget; request: Record<string, unknown> };
  await authorize(ctx, actor, target); // access may have changed since begin
  const staged = JSON.parse(u.files) as StagedFile[];
  const files: FileInput[] = [];
  const missing: string[] = [];
  for (const f of staged) {
    const bytes = await ctx.blobs.get(f.sha256);
    if (!bytes) missing.push(f.path);
    else files.push({ path: f.path, bytes });
  }
  if (missing.length) throw new InvalidInput(`not uploaded yet: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ` and ${missing.length - 5} more` : ''}`, 'files');
  const claimed = await ctx.db.updateTable('uploads').set({ status: 'committing' }).where('id', '=', u.id).where('status', '=', 'open').executeTakeFirst();
  if (Number(claimed.numUpdatedRows) !== 1) return claimUpload(ctx, actor, uploadId); // someone else moved it: report their state
  return { target, request, files };
}

export async function finishUpload(ctx: Ctx, uploadId: string, result: Record<string, unknown>): Promise<void> {
  await ctx.db.updateTable('uploads').set({ status: 'committed', result: JSON.stringify(result) }).where('id', '=', uploadId).where('status', '=', 'committing').execute();
}

/** A failed publish leaves the upload open, so the client can fix what was wrong (or retry) and commit again. */
export async function releaseUpload(ctx: Ctx, uploadId: string): Promise<void> {
  await ctx.db.updateTable('uploads').set({ status: 'open' }).where('id', '=', uploadId).where('status', '=', 'committing').execute();
}

/** For GC: contents staged by uploads that can still be committed (their blobs must survive the 1 h grace). */
export async function stagedShas(ctx: Ctx, now = Date.now()): Promise<Set<string>> {
  const rows = await ctx.db.selectFrom('uploads').select('files').where('status', '!=', 'committed').where('expires_at', '>', new Date(now).toISOString()).execute();
  return new Set(rows.flatMap((r) => (JSON.parse(r.files) as StagedFile[]).map((f) => f.sha256)));
}

/** GC: drop uploads a day past expiry (committed ones too: their result only matters for retries). */
export async function pruneUploads(ctx: Ctx, now = Date.now()): Promise<void> {
  await ctx.db.deleteFrom('uploads').where('expires_at', '<', new Date(now - 24 * 3600_000).toISOString()).execute();
}
