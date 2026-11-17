import type { Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  // 1 = may create personal API tokens (default). Instance admins switch it per user.
  await db.schema.alterTable('users').addColumn('can_create_tokens', 'integer', (c) => c.notNull().defaultTo(1)).execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('users').dropColumn('can_create_tokens').execute();
}
