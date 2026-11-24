import type { Kysely } from 'kysely';

/**
 * View counts: one row per artifact, UTC day and viewer (a signed-in user, or all public-link visitors together as
 * `public`). No IP addresses or user agents: only who (people the artifact is already shared with) and how often.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.createTable('artifact_views')
    .addColumn('artifact_id', 'text', (c) => c.notNull().references('artifacts.id').onDelete('cascade'))
    .addColumn('day', 'text', (c) => c.notNull()) // YYYY-MM-DD (UTC)
    .addColumn('viewer', 'text', (c) => c.notNull()) // `u:<userId>` or `public`
    .addColumn('user_id', 'text', (c) => c.references('users.id').onDelete('cascade'))
    .addColumn('views', 'integer', (c) => c.notNull())
    .addColumn('last_version', 'integer', (c) => c.notNull())
    .addColumn('last_at', 'text', (c) => c.notNull())
    .addPrimaryKeyConstraint('artifact_views_pk', ['artifact_id', 'day', 'viewer'])
    .execute();
  await db.schema.createIndex('artifact_views_day_idx').on('artifact_views').column('day').execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('artifact_views').execute();
}
