import type { Kysely } from 'kysely';

/** Which agent (API token) last worked on an artifact, and with what tool: shown in the viewer for 15 minutes. */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.createTable('agent_presence')
    .addColumn('artifact_id', 'text', (c) => c.notNull().references('artifacts.id').onDelete('cascade'))
    .addColumn('token_id', 'text', (c) => c.notNull().references('api_tokens.id').onDelete('cascade'))
    .addColumn('user_id', 'text', (c) => c.notNull().references('users.id').onDelete('cascade'))
    .addColumn('tool', 'text', (c) => c.notNull())
    .addColumn('at', 'text', (c) => c.notNull())
    .addPrimaryKeyConstraint('agent_presence_pk', ['artifact_id', 'token_id'])
    .execute();
  await db.schema.createIndex('agent_presence_at_idx').on('agent_presence').column('at').execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('agent_presence').execute();
}
