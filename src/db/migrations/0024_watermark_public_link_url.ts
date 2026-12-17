import type { Kysely } from 'kysely';

/**
 * - `entities.watermark`: artifact pages carry a watermark naming the viewer (entity admins; off by default).
 * - `public_links.token_enc`: the link token, AES-GCM with APP_SECRET (purpose `public-link`), so editors+ can copy
 *   the link again. Null for links made before this migration (their token was only ever hashed).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('entities').addColumn('watermark', 'integer', (c) => c.notNull().defaultTo(0)).execute();
  await db.schema.alterTable('public_links').addColumn('token_enc', 'text').execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('public_links').dropColumn('token_enc').execute();
  await db.schema.alterTable('entities').dropColumn('watermark').execute();
}
