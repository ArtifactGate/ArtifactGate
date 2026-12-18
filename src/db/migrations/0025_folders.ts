import { MysqlAdapter, type Kysely } from 'kysely';

/**
 * Folders inside projects (two levels: folder → subfolder), each one a share target like projects and artifacts.
 * - `folders.slug` is unique per entity: folder URLs (`/e/<entity>/f/<slug>`) leave out the project and parent, so a
 *   folder-only member never sees their slugs.
 * - `deleted_at` + `deleted_with`: deleting a folder soft-deletes its subfolder and live artifacts in one batch;
 *   `deleted_with` = the folder whose delete took them, so restoring it brings back exactly that batch.
 * - `artifacts.folder_id`: the folder an artifact is filed in (its project's; null = project root or loose).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.createTable('folders')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('entity_id', 'text', (c) => c.notNull().references('entities.id').onDelete('cascade'))
    .addColumn('project_id', 'text', (c) => c.notNull().references('projects.id'))
    .addColumn('parent_id', 'text', (c) => c.references('folders.id'))
    .addColumn('slug', 'text', (c) => c.notNull())
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('created_by', 'text', (c) => c.notNull().references('users.id'))
    .addColumn('created_at', 'text', (c) => c.notNull())
    .addColumn('deleted_at', 'text')
    .addColumn('deleted_with', 'text')
    .addUniqueConstraint('folders_entity_slug_uq', ['entity_id', 'slug'])
    .execute();
  await db.schema.createIndex('folders_project_idx').on('folders').column('project_id').execute();
  await db.schema.createIndex('folders_parent_idx').on('folders').column('parent_id').execute();
  await db.schema.alterTable('artifacts').addColumn('folder_id', 'text', (c) => c.references('folders.id')).execute();
  await db.schema.alterTable('artifacts').addColumn('deleted_with', 'text').execute();
  await db.schema.createIndex('artifacts_folder_idx').on('artifacts').column('folder_id').execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  const drop = db.schema.dropIndex('artifacts_folder_idx');
  await (db.getExecutor().adapter instanceof MysqlAdapter ? drop.on('artifacts') : drop).execute();
  await db.schema.alterTable('artifacts').dropColumn('deleted_with').execute();
  await db.schema.alterTable('artifacts').dropColumn('folder_id').execute();
  await db.schema.dropTable('folders').execute();
}
