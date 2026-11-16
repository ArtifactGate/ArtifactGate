import crypto from 'node:crypto';
import { sql } from 'kysely';
import type { ArtifactsTable, VersionsTable } from '@/db/types';
import { isInstanceAdmin, requireEntityCreator, requireRole } from './access';
import { recordAudit } from './audit';
import type { Actor, Ctx } from './ctx';
import { InvalidInput, NotFound } from './errors';
import { contentTypeFor, normalizeFilePath } from './paths';
import { slugify, uniqueSlug } from './slug';

export type FileInput = { path: string; content: string; encoding: 'utf8' | 'base64' };
export type Artifact = ArtifactsTable;
export type Version = VersionsTable;
export type ArtifactSummary = Pick<Artifact, 'id' | 'entity_id' | 'project_id' | 'slug' | 'title' | 'kind' | 'updated_at'>;
type FileMeta = { path: string; contentType: string; size: number; sha256: string };

const ENTRY = { html: 'index.html', markdown: 'index.md' } as const;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** Validate + decode every file before anything is written. */
function decodeFiles(ctx: Ctx, kind: Artifact['kind'], files: FileInput[]) {
  if (!files.length) throw new InvalidInput('at least one file required', 'files');
  const seen = new Set<string>();
  let total = 0;
  const decoded = files.map((f) => {
    const path = normalizeFilePath(f.path);
    if (seen.has(path)) throw new InvalidInput(`duplicate file path ${path}`, 'files');
    seen.add(path);
    if (f.encoding === 'base64' && !BASE64.test(f.content)) throw new InvalidInput(`file ${path}: invalid base64`, 'files');
    const bytes = f.encoding === 'base64' ? new Uint8Array(Buffer.from(f.content, 'base64')) : new TextEncoder().encode(f.content);
    total += bytes.byteLength;
    return { path, bytes };
  });
  if (total > ctx.config.maxUploadBytes) throw new InvalidInput(`upload is ${total} bytes; limit is ${ctx.config.maxUploadBytes}`, 'files');
  if (!seen.has(ENTRY[kind])) throw new InvalidInput(`${kind} artifact needs an ${ENTRY[kind]} entry file`, 'files');
  return decoded;
}

async function storeFiles(ctx: Ctx, decoded: { path: string; bytes: Uint8Array }[]): Promise<FileMeta[]> {
  // Blobs first, DB second: a crash leaves only unreferenced blobs (GC'd later), never a version pointing at nothing.
  return Promise.all(decoded.map(async (d) => ({ path: d.path, contentType: contentTypeFor(d.path), size: d.bytes.byteLength, sha256: await ctx.blobs.put(d.bytes) })));
}

/** All publish-time input checks that need no DB. Callers with side effects (e.g. creating a project) run this first. */
export function validateArtifactInput(ctx: Ctx, input: { title: string; kind: Artifact['kind']; files: FileInput[] }) {
  const title = input.title.trim();
  if (!title) throw new InvalidInput('title required', 'title');
  if (input.kind !== 'html' && input.kind !== 'markdown') throw new InvalidInput('kind must be html or markdown', 'kind');
  return { title, decoded: decodeFiles(ctx, input.kind, input.files) };
}

export async function publishArtifact(
  ctx: Ctx, actor: Actor,
  input: { entityId: string; projectId?: string; title: string; kind: Artifact['kind']; files: FileInput[]; message?: string },
): Promise<{ artifact: Artifact; version: Version }> {
  if (input.projectId) {
    await requireRole(ctx, actor, { type: 'project', id: input.projectId }, 'editor');
    const p = await ctx.db.selectFrom('projects').select('entity_id').where('id', '=', input.projectId).executeTakeFirstOrThrow();
    if (p.entity_id !== input.entityId) throw new InvalidInput('project belongs to a different entity', 'project');
  } else {
    await requireEntityCreator(ctx, actor, input.entityId);
  }
  const { title, decoded } = validateArtifactInput(ctx, input);
  const files = await storeFiles(ctx, decoded);

  const now = new Date().toISOString();
  const artifactId = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  return ctx.db.transaction().execute(async (trx) => {
    const slug = await uniqueSlug(slugify(title), async (s) =>
      !!(await trx.selectFrom('artifacts').select('id').where('entity_id', '=', input.entityId).where('slug', '=', s).executeTakeFirst()));
    const artifact: Artifact = {
      id: artifactId, entity_id: input.entityId, project_id: input.projectId ?? null, slug, title, kind: input.kind,
      created_by: actor.userId, current_version_id: versionId, created_at: now, updated_at: now, deleted_at: null,
    };
    const version: Version = { id: versionId, artifact_id: artifactId, number: 1, created_by_user: actor.userId, created_by_token: actor.tokenId ?? null, message: input.message ?? null, created_at: now };
    await trx.insertInto('artifacts').values(artifact).execute();
    await trx.insertInto('versions').values(version).execute();
    await trx.insertInto('version_files').values(files.map((f) => ({ version_id: versionId, path: f.path, blob_sha256: f.sha256, size: f.size, content_type: f.contentType }))).execute();
    if (!input.projectId) {
      await trx.insertInto('share_members').values({ target_type: 'artifact', target_id: artifactId, user_id: actor.userId, role: 'owner', source: 'direct', created_at: now }).execute();
    }
    await recordAudit(ctx, { actor, action: 'artifact.published', targetType: 'artifact', targetId: artifactId, entityId: input.entityId, metadata: { version: 1, files: files.length } }, trx);
    return { artifact, version };
  });
}

export async function updateArtifact(ctx: Ctx, actor: Actor, input: { artifactId: string; files: FileInput[]; message?: string }): Promise<Version> {
  await requireRole(ctx, actor, { type: 'artifact', id: input.artifactId }, 'editor');
  const art = await ctx.db.selectFrom('artifacts').select(['kind', 'entity_id']).where('id', '=', input.artifactId).executeTakeFirstOrThrow();
  const files = await storeFiles(ctx, decodeFiles(ctx, art.kind, input.files));

  const now = new Date().toISOString();
  return ctx.db.transaction().execute(async (trx) => {
    // Touching the artifact row first takes a row lock on postgres (and sqlite serializes writers),
    // so concurrent updates queue here and max(number)+1 is gapless and unique.
    await trx.updateTable('artifacts').set({ updated_at: now }).where('id', '=', input.artifactId).execute();
    const { max } = await trx.selectFrom('versions').select(sql<number>`coalesce(max(number), 0)`.as('max')).where('artifact_id', '=', input.artifactId).executeTakeFirstOrThrow();
    const version: Version = { id: crypto.randomUUID(), artifact_id: input.artifactId, number: Number(max) + 1, created_by_user: actor.userId, created_by_token: actor.tokenId ?? null, message: input.message ?? null, created_at: now };
    await trx.insertInto('versions').values(version).execute();
    await trx.insertInto('version_files').values(files.map((f) => ({ version_id: version.id, path: f.path, blob_sha256: f.sha256, size: f.size, content_type: f.contentType }))).execute();
    await trx.updateTable('artifacts').set({ current_version_id: version.id }).where('id', '=', input.artifactId).execute();
    await recordAudit(ctx, { actor, action: 'artifact.versioned', targetType: 'artifact', targetId: input.artifactId, entityId: art.entity_id, metadata: { version: version.number, files: files.length } }, trx);
    return version;
  });
}

export async function getArtifact(ctx: Ctx, actor: Actor, input: { artifactId: string; version?: number }): Promise<{ artifact: Artifact; version: Version; files: FileMeta[] }> {
  await requireRole(ctx, actor, { type: 'artifact', id: input.artifactId }, 'viewer');
  const artifact = await ctx.db.selectFrom('artifacts').selectAll().where('id', '=', input.artifactId).executeTakeFirstOrThrow();
  let q = ctx.db.selectFrom('versions').selectAll().where('artifact_id', '=', input.artifactId);
  q = input.version === undefined ? q.where('id', '=', artifact.current_version_id!) : q.where('number', '=', input.version);
  const version = await q.executeTakeFirst();
  if (!version) throw new NotFound('version');
  const files = await ctx.db.selectFrom('version_files').select(['path', 'content_type', 'size', 'blob_sha256']).where('version_id', '=', version.id).orderBy('path').execute();
  return { artifact, version, files: files.map((f) => ({ path: f.path, contentType: f.content_type, size: Number(f.size), sha256: f.blob_sha256 })) };
}

export async function readArtifactFile(ctx: Ctx, actor: Actor, input: { artifactId: string; version?: number; path: string }): Promise<{ bytes: Uint8Array; contentType: string }> {
  const { files } = await getArtifact(ctx, actor, input);
  const f = files.find((x) => x.path === input.path);
  if (!f) throw new NotFound('file');
  const bytes = await ctx.blobs.get(f.sha256);
  if (!bytes) throw new Error(`blob ${f.sha256} missing from storage`);
  return { bytes, contentType: f.contentType };
}

/** Artifacts the actor can view. Mirrors effectiveRole's rules in SQL so listing doesn't do N access checks. */
export async function listArtifacts(ctx: Ctx, actor: Actor, input: { entityId?: string; projectId?: string }): Promise<ArtifactSummary[]> {
  const user = await ctx.db.selectFrom('users').select('status').where('id', '=', actor.userId).executeTakeFirst();
  if (!user || user.status !== 'active') return [];
  const admin = await isInstanceAdmin(ctx, actor.userId);
  let q = ctx.db.selectFrom('artifacts as a')
    .select(['a.id', 'a.entity_id', 'a.project_id', 'a.slug', 'a.title', 'a.kind', 'a.updated_at'])
    .where('a.deleted_at', 'is', null);
  if (input.entityId) q = q.where('a.entity_id', '=', input.entityId);
  if (input.projectId) q = q.where('a.project_id', '=', input.projectId);
  if (actor.tokenEntityId) q = q.where('a.entity_id', '=', actor.tokenEntityId);
  if (actor.tokenProjectId) q = q.where('a.project_id', '=', actor.tokenProjectId);
  if (!admin) {
    q = q.where((eb) => eb.or([
      eb.exists(eb.selectFrom('entity_members as em').select('em.user_id')
        .whereRef('em.entity_id', '=', 'a.entity_id').where('em.user_id', '=', actor.userId).where('em.role', '=', 'admin')),
      eb.exists(eb.selectFrom('share_members as s').select('s.user_id').where('s.user_id', '=', actor.userId)
        .where((e2) => e2.or([
          e2.and([e2('s.target_type', '=', 'project'), e2('s.target_id', '=', e2.ref('a.project_id'))]),
          e2.and([e2('a.project_id', 'is', null), e2('s.target_type', '=', 'artifact'), e2('s.target_id', '=', e2.ref('a.id'))]),
        ]))),
    ]));
  }
  return q.orderBy('a.updated_at', 'desc').execute();
}

/** Version count per artifact id. Callers pass ids they already listed through listArtifacts (access-checked). */
export async function countVersions(ctx: Ctx, artifactIds: string[]): Promise<Map<string, number>> {
  if (!artifactIds.length) return new Map();
  const rows = await ctx.db.selectFrom('versions').select(['artifact_id', (eb) => eb.fn.countAll().as('n')])
    .where('artifact_id', 'in', artifactIds).groupBy('artifact_id').execute();
  return new Map(rows.map((r) => [r.artifact_id, Number(r.n)]));
}
