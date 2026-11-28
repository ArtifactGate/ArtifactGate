import type { Kysely } from 'kysely';

/**
 * Blobs a GC is about to delete on a store whose delete can race a put (S3: HEAD then DELETE). A publish that wrote
 * one of these contents re-writes it after its version commits (src/jobs/gc.ts). Pruned a day later.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.createTable('blob_deletions')
    .addColumn('sha256', 'text', (c) => c.primaryKey())
    .addColumn('at', 'text', (c) => c.notNull())
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('blob_deletions').execute();
}
