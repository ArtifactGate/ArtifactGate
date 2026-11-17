import type { Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.createTable('tags')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('entity_id', 'text', (c) => c.notNull().references('entities.id').onDelete('cascade'))
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('name_key', 'text', (c) => c.notNull()) // lower(trim(name)): case-insensitive uniqueness
    .addColumn('created_by', 'text', (c) => c.references('users.id'))
    .addColumn('created_at', 'text', (c) => c.notNull())
    .addUniqueConstraint('tags_entity_key_uq', ['entity_id', 'name_key'])
    .execute();
  await db.schema.createTable('project_tags')
    .addColumn('project_id', 'text', (c) => c.notNull().references('projects.id').onDelete('cascade'))
    .addColumn('tag_id', 'text', (c) => c.notNull().references('tags.id').onDelete('cascade'))
    .addPrimaryKeyConstraint('project_tags_pk', ['project_id', 'tag_id'])
    .execute();
  await db.schema.createTable('artifact_tags')
    .addColumn('artifact_id', 'text', (c) => c.notNull().references('artifacts.id').onDelete('cascade'))
    .addColumn('tag_id', 'text', (c) => c.notNull().references('tags.id').onDelete('cascade'))
    .addPrimaryKeyConstraint('artifact_tags_pk', ['artifact_id', 'tag_id'])
    .execute();
  await db.schema.createIndex('project_tags_tag_idx').on('project_tags').column('tag_id').execute();
  await db.schema.createIndex('artifact_tags_tag_idx').on('artifact_tags').column('tag_id').execute();
}

export async function down(): Promise<void> {
  throw new Error('0004_tags is not reversible');
}
