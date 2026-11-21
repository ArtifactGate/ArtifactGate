import type { Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  // 'person' (signs in) or 'service' (API tokens only, managed by its entity's admins; never signs in).
  await db.schema.alterTable('users').addColumn('kind', 'text', (c) => c.notNull().defaultTo('person')).execute();
  // Service accounts: the entity whose admins manage it (null for people).
  await db.schema.alterTable('users').addColumn('service_entity_id', 'text', (c) => c.references('entities.id')).execute();
  // Set by an instance admin (deactivate / tokens off): the entity's admins can't reactivate it or mint tokens.
  await db.schema.alterTable('users').addColumn('service_locked', 'integer', (c) => c.notNull().defaultTo(0)).execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('users').dropColumn('service_locked').execute();
  await db.schema.alterTable('users').dropColumn('service_entity_id').execute();
  await db.schema.alterTable('users').dropColumn('kind').execute();
}
