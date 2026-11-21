import type { Kysely } from 'kysely';

/** Staged uploads: begin (declare files) → PUT each missing file → commit. Bytes live in the blob store meanwhile. */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.createTable('uploads')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('user_id', 'text', (c) => c.notNull().references('users.id').onDelete('cascade'))
    .addColumn('idem_key', 'text') // client's idempotency key; unique per user
    .addColumn('request_hash', 'text', (c) => c.notNull()) // same key + different request → conflict
    .addColumn('target', 'text', (c) => c.notNull()) // JSON: what commit publishes (tool arguments minus files)
    .addColumn('files', 'text', (c) => c.notNull()) // JSON [{path, sha256, size}]
    .addColumn('status', 'text', (c) => c.notNull()) // open | committing | committed
    .addColumn('result', 'text') // JSON tool result once committed
    .addColumn('claimed_at', 'text') // when a commit started: a commit that died is taken over after a while
    .addColumn('created_at', 'text', (c) => c.notNull())
    .addColumn('expires_at', 'text', (c) => c.notNull())
    .execute();
  await db.schema.createIndex('uploads_user_key').on('uploads').columns(['user_id', 'idem_key']).unique().execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('uploads').execute();
}
