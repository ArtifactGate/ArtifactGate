import type { Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  // ISO time the project was archived (read-only, hidden from the entity list); null = active.
  await db.schema.alterTable('projects').addColumn('archived_at', 'text').execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('projects').dropColumn('archived_at').execute();
}
