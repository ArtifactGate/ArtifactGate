import type { Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  // A Google group admitted to an entity / project / artifact at a role.
  await db.schema.createTable('group_grants')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('scope', 'text', (c) => c.notNull())
    .addColumn('target_id', 'text', (c) => c.notNull())
    .addColumn('entity_id', 'text', (c) => c.notNull().references('entities.id').onDelete('cascade'))
    .addColumn('group_email', 'text', (c) => c.notNull())
    .addColumn('role', 'text', (c) => c.notNull())
    .addColumn('created_by', 'text', (c) => c.notNull().references('users.id'))
    .addColumn('created_at', 'text', (c) => c.notNull())
    .addColumn('last_synced_at', 'text')
    .addColumn('last_error', 'text')
    .addColumn('failures', 'integer', (c) => c.notNull().defaultTo(0))
    .addUniqueConstraint('group_grants_target_group_uq', ['scope', 'target_id', 'group_email'])
    .execute();

  // Last known membership per grant, keyed on the Google account id (= OIDC sub), never on email. member 0 = a login
  // found them NOT in the group. checked_at lets a sync keep facts a login recorded after the sync's fetch began.
  // Kept as-is when a sync fails: never revoke on error.
  await db.schema.createTable('group_grant_members')
    .addColumn('grant_id', 'text', (c) => c.notNull().references('group_grants.id').onDelete('cascade'))
    .addColumn('subject', 'text', (c) => c.notNull())
    .addColumn('email', 'text', (c) => c.notNull())
    .addColumn('member', 'integer', (c) => c.notNull().defaultTo(1))
    .addColumn('checked_at', 'text', (c) => c.notNull())
    .addPrimaryKeyConstraint('group_grant_members_pk', ['grant_id', 'subject'])
    .execute();
  await db.schema.createIndex('group_grant_members_subject_idx').on('group_grant_members').column('subject').execute();

  // Google Workspace domains whose verified users (hd claim) join the entity as members.
  await db.schema.createTable('entity_domains')
    .addColumn('entity_id', 'text', (c) => c.notNull().references('entities.id').onDelete('cascade'))
    .addColumn('domain', 'text', (c) => c.notNull())
    .addColumn('created_by', 'text', (c) => c.notNull().references('users.id'))
    .addColumn('created_at', 'text', (c) => c.notNull())
    .addPrimaryKeyConstraint('entity_domains_pk', ['entity_id', 'domain'])
    .execute();
}

export async function down(): Promise<void> {
  throw new Error('0007_groups is not reversible');
}
