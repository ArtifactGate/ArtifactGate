import type { Kysely } from 'kysely';

/**
 * Contents actually sent to a staged upload (PUT / upload_file). A commit takes a declared sha only from here or from
 * the target artifact's own versions: the blob store is shared, so "the store has it" proves nothing about the caller.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.createTable('upload_received')
    .addColumn('upload_id', 'text', (c) => c.notNull().references('uploads.id').onDelete('cascade'))
    .addColumn('sha256', 'text', (c) => c.notNull())
    .addPrimaryKeyConstraint('upload_received_pk', ['upload_id', 'sha256'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('upload_received').execute();
}
