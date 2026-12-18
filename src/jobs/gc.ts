import { lockRow } from '@/db/lock';
import { pruneUploads, stagedShas } from '@/domain/uploads';
import { pruneOauth } from '@/auth/oauth';
import { pruneAuthTokens } from '@/auth/password-reset';
import { pruneSessions } from '@/auth/sessions';
import { recordAudit } from '@/domain/audit';
import { pruneAudit } from '@/domain/audit-log';
import { SYSTEM, type Ctx } from '@/domain/ctx';
import { prunePresence } from '@/domain/presence';
import { pruneRateHits } from '@/ops/rate-limit';
import { pruneViews } from '@/domain/views';

const RESTORE_WINDOW_MS = 30 * 24 * 3600_000;
const BLOB_GRACE_MS = 3600_000; // blobs are written before their version commits; never collect fresh ones

/**
 * Purges artifacts soft-deleted more than 30 days ago (versions/files/shares cascade), then deletes blobs
 * that no version references and that are older than 1 h, then prunes audit events past AUDIT_RETENTION_DAYS.
 */
export async function runGc(ctx: Ctx, now = Date.now()): Promise<{ purgedArtifacts: number; purgedFolders: number; deletedBlobs: number; prunedAuditEvents: number }> {
  const cutoff = new Date(now - RESTORE_WINDOW_MS).toISOString();
  const expired = await ctx.db.selectFrom('artifacts').select(['id', 'entity_id']).where('deleted_at', '<', cutoff).execute();
  let purged = 0;
  for (const a of expired) {
    await ctx.db.transaction().execute(async (trx) => {
      // Still deleted long enough, re-checked under the row lock: a restore since the list above keeps it (and one
      // racing this transaction waits for it, then finds nothing to restore).
      await lockRow(trx, 'artifacts', a.id);
      const still = await trx.selectFrom('artifacts').select('id').where('id', '=', a.id).where('deleted_at', '<', cutoff).executeTakeFirst();
      if (!still) return;
      purged++;
      await trx.deleteFrom('share_members').where('target_type', '=', 'artifact').where('target_id', '=', a.id).execute();
      await trx.deleteFrom('group_grants').where('scope', '=', 'artifact').where('target_id', '=', a.id).execute();
      await trx.deleteFrom('invites').where('scope', '=', 'artifact').where('target_id', '=', a.id).execute(); // no FK: by hand
      await trx.deleteFrom('artifacts').where('id', '=', a.id).execute(); // versions + version_files cascade
      await recordAudit(ctx, { actor: SYSTEM, action: 'artifact.purged', targetType: 'artifact', targetId: a.id, entityId: a.entity_id }, trx);
    });
  }

  const purgedFolders = await purgeFolders(ctx, cutoff);

  const referenced = new Set((await ctx.db.selectFrom('version_files').select('blob_sha256').distinct().execute()).map((r) => r.blob_sha256));
  for (const sha of await stagedShas(ctx, now)) referenced.add(sha); // uploads still being assembled
  await pruneUploads(ctx, now);
  await pruneOauth(ctx, now);
  await ctx.blobs.sweepLeftovers(now - BLOB_GRACE_MS);
  await ctx.db.deleteFrom('blob_deletions').where('at', '<', new Date(now - 86_400_000).toISOString()).execute();
  let deletedBlobs = 0;
  for await (const b of ctx.blobs.list()) {
    if (referenced.has(b.sha) || now - b.mtimeMs < BLOB_GRACE_MS) continue;
    // Not delete(): an upload of the same content may have refreshed it since list() looked.
    if (ctx.blobs.racyDelete ? await deleteRacy(ctx, b.sha, now - BLOB_GRACE_MS) : await ctx.blobs.deleteIfStale(b.sha, now - BLOB_GRACE_MS)) deletedBlobs++;
  }
  // ponytail: loads every referenced sha into memory; switch to batched existence checks past ~millions of files.
  // `ag login` codes live 2 minutes; keep a day of them for support, then drop.
  await ctx.db.deleteFrom('cli_logins').where('expires_at', '<', new Date(now - 86_400_000).toISOString()).execute();
  await pruneSessions(ctx, now);
  await pruneAuthTokens(ctx, now);
  await prunePresence(ctx, now);
  await pruneRateHits(ctx, now);
  await pruneViews(ctx, now);
  const prunedAuditEvents = await pruneAudit(ctx, now);
  if (prunedAuditEvents) await recordAudit(ctx, { actor: SYSTEM, action: 'audit.pruned', metadata: { deleted: prunedAuditEvents, retentionDays: ctx.config.auditRetentionDays } });
  await recordAudit(ctx, { actor: SYSTEM, action: 'gc.run', metadata: { purgedArtifacts: purged, purgedFolders, deletedBlobs, prunedAuditEvents } });
  return { purgedArtifacts: purged, purgedFolders, deletedBlobs, prunedAuditEvents };
}

/**
 * Folders deleted more than 30 days ago, subfolders before parents, once no artifact row points at them any more (the
 * artifacts of the same delete were purged just above; one still restorable keeps its folder for now). Their share
 * lists, invites and group grants go with them.
 */
async function purgeFolders(ctx: Ctx, cutoff: string): Promise<number> {
  const expired = await ctx.db.selectFrom('folders').select(['id', 'entity_id', 'parent_id']).where('deleted_at', '<', cutoff).execute();
  expired.sort((a, b) => Number(!a.parent_id) - Number(!b.parent_id) || a.id.localeCompare(b.id));
  let purged = 0;
  for (const f of expired) {
    await ctx.db.transaction().execute(async (trx) => {
      await lockRow(trx, 'folders', f.id); // same lock as restoreFolder
      const still = await trx.selectFrom('folders').select('id').where('id', '=', f.id).where('deleted_at', '<', cutoff).executeTakeFirst();
      if (!still) return;
      const used = await trx.selectFrom('artifacts').select('id').where('folder_id', '=', f.id).limit(1).executeTakeFirst()
        ?? await trx.selectFrom('folders').select('id').where('parent_id', '=', f.id).limit(1).executeTakeFirst();
      if (used) return;
      purged++;
      await trx.deleteFrom('share_members').where('target_type', '=', 'folder').where('target_id', '=', f.id).execute();
      await trx.deleteFrom('group_grants').where('scope', '=', 'folder').where('target_id', '=', f.id).execute();
      await trx.deleteFrom('invites').where('scope', '=', 'folder').where('target_id', '=', f.id).execute(); // no FK: by hand
      await trx.deleteFrom('folders').where('id', '=', f.id).execute();
      await recordAudit(ctx, { actor: SYSTEM, action: 'folder.purged', targetType: 'folder', targetId: f.id, entityId: f.entity_id }, trx);
    });
  }
  return purged;
}

/**
 * A delete that can lose a racing put of the same bytes (S3's HEAD then DELETE), made safe from both sides:
 * GC marks the sha in `blob_deletions` first, keeps the bytes, deletes, then looks for references again and writes
 * the bytes back if a version (or staged upload) now uses them. A publish, once its version has committed, re-writes
 * any of its contents that carry a mark (`keepStored` in src/domain/artifacts.ts). A version committed before GC's
 * second look is restored by GC; one committed after it is restored by its publisher, whose re-write comes after
 * the delete. Either way no version is left pointing at nothing.
 */
async function deleteRacy(ctx: Ctx, sha: string, cutoffMs: number): Promise<boolean> {
  const at = new Date().toISOString();
  await ctx.db.insertInto('blob_deletions').values({ sha256: sha, at }).onConflict((oc) => oc.column('sha256').doUpdateSet({ at })).execute();
  if (await inUse(ctx, sha)) return false;
  const bytes = await ctx.blobs.get(sha);
  if (!bytes || !(await ctx.blobs.deleteIfStale(sha, cutoffMs))) return false;
  if (!(await inUse(ctx, sha))) return true;
  await ctx.blobs.put(bytes);
  return false;
}

/** Referenced right now: by a version, or sent to an upload that can still commit. */
async function inUse(ctx: Ctx, sha: string): Promise<boolean> {
  const v = await ctx.db.selectFrom('version_files').select('version_id').where('blob_sha256', '=', sha).limit(1).executeTakeFirst();
  if (v) return true;
  const u = await ctx.db.selectFrom('upload_received as r').innerJoin('uploads as u', 'u.id', 'r.upload_id').select('u.id')
    .where('r.sha256', '=', sha).where('u.status', '!=', 'committed').limit(1).executeTakeFirst();
  return !!u;
}
