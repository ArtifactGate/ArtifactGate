import type { Kysely } from 'kysely';

// Portable types only (text/integer) so the same migration runs on postgres and sqlite.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.createTable('feedback_dispatches')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('entity_id', 'text', (c) => c.notNull().references('entities.id').onDelete('cascade'))
    .addColumn('artifact_id', 'text', (c) => c.notNull().references('artifacts.id').onDelete('cascade'))
    .addColumn('version_id', 'text', (c) => c.notNull().references('versions.id').onDelete('cascade'))
    .addColumn('comment_id', 'text', (c) => c.references('comments.id').onDelete('cascade'))
    .addColumn('note', 'text')
    .addColumn('status', 'text', (c) => c.notNull())
    .addColumn('created_by', 'text', (c) => c.notNull().references('users.id'))
    .addColumn('claimed_by_user', 'text', (c) => c.references('users.id'))
    .addColumn('claimed_by_token', 'text', (c) => c.references('api_tokens.id').onDelete('set null'))
    .addColumn('lease_expires_at', 'text')
    .addColumn('summary', 'text')
    .addColumn('resolved_version', 'integer')
    .addColumn('created_at', 'text', (c) => c.notNull())
    .addColumn('updated_at', 'text', (c) => c.notNull())
    .addColumn('completed_at', 'text')
    .execute();
  await db.schema.createIndex('feedback_dispatches_status_entity_idx')
    .on('feedback_dispatches').columns(['status', 'entity_id', 'created_at']).execute();
  await db.schema.createIndex('feedback_dispatches_artifact_status_idx')
    .on('feedback_dispatches').columns(['artifact_id', 'status', 'created_at']).execute();
}

export async function down(): Promise<void> {
  throw new Error('0010_feedback_dispatches is not reversible');
}
