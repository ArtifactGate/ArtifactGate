import type { Kysely } from 'kysely';

/** `ag login`: one-time codes a signed-in user approves in the browser; the CLI trades one (plus its PKCE verifier) for a token. */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.createTable('cli_logins')
    .addColumn('code_hash', 'text', (c) => c.primaryKey()) // sha256 of the code; the code itself is never stored
    .addColumn('user_id', 'text', (c) => c.notNull().references('users.id').onDelete('cascade'))
    .addColumn('challenge', 'text', (c) => c.notNull()) // base64url(sha256(verifier))
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('scope', 'text', (c) => c.notNull())
    .addColumn('created_at', 'text', (c) => c.notNull())
    .addColumn('expires_at', 'text', (c) => c.notNull())
    .addColumn('used_at', 'text')
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('cli_logins').execute();
}
