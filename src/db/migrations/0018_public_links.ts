import type { Kysely } from 'kysely';

/** Public read-only links: off per entity unless an admin allows them; at most one live link per artifact. */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('entities').addColumn('allow_public_links', 'integer', (c) => c.notNull().defaultTo(0)).execute();
  await db.schema.createTable('public_links')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('artifact_id', 'text', (c) => c.notNull().unique().references('artifacts.id').onDelete('cascade'))
    .addColumn('token_hash', 'text', (c) => c.notNull().unique()) // sha256 of the link token; the token is shown once
    .addColumn('created_by', 'text', (c) => c.notNull().references('users.id'))
    .addColumn('created_at', 'text', (c) => c.notNull())
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('public_links').execute();
  await db.schema.alterTable('entities').dropColumn('allow_public_links').execute();
}
