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
export async function runGc(ctx: Ctx, now = Date.now()): Promise<{ purgedArtifacts: number; deletedBlobs: number; prunedAuditEvents: number }> {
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

  const referenced = new Set((await ctx.db.selectFrom('version_files').select('blob_sha256').distinct().execute()).map((r) => r.blob_sha256));
  for (const sha of await stagedShas(ctx, now)) referenced.add(sha); // uploads still being assembled
  await pruneUploads(ctx, now);
  await pruneOauth(ctx, now);
  await ctx.blobs.sweepLeftovers(now - BLOB_GRACE_MS);
  let deletedBlobs = 0;
  for await (const b of ctx.blobs.list()) {
    if (referenced.has(b.sha) || now - b.mtimeMs < BLOB_GRACE_MS) continue;
    // Not delete(): an upload of the same content may have refreshed it since list() looked.
    if (await ctx.blobs.deleteIfStale(b.sha, now - BLOB_GRACE_MS)) deletedBlobs++;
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
  await recordAudit(ctx, { actor: SYSTEM, action: 'gc.run', metadata: { purgedArtifacts: purged, deletedBlobs, prunedAuditEvents } });
  return { purgedArtifacts: purged, deletedBlobs, prunedAuditEvents };
}
