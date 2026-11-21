import type { Kysely } from 'kysely';

/** TOTP two-factor for password sign-in: the seed (encrypted), single-use recovery codes, and pending sign-ins. */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.createTable('totp_credentials')
    .addColumn('user_id', 'text', (c) => c.primaryKey().references('users.id').onDelete('cascade'))
    .addColumn('secret_enc', 'text', (c) => c.notNull()) // AES-256-GCM (HKDF of APP_SECRET, purpose totp-seed)
    .addColumn('confirmed_at', 'text') // null = set up but not confirmed with a code yet (not enforced)
    .addColumn('last_step', 'integer', (c) => c.notNull().defaultTo(0)) // highest 30 s step used: each code works once
    .addColumn('failed_count', 'integer', (c) => c.notNull().defaultTo(0)) // wrong codes in a row, across sign-ins and settings
    .addColumn('locked_until', 'text') // 10 wrong codes → no code accepted for 15 minutes
    .addColumn('created_at', 'text', (c) => c.notNull())
    .execute();
  await db.schema.createTable('totp_recovery_codes')
    .addColumn('code_hash', 'text', (c) => c.primaryKey())
    .addColumn('user_id', 'text', (c) => c.notNull().references('users.id').onDelete('cascade'))
    .addColumn('used_at', 'text')
    .addColumn('created_at', 'text', (c) => c.notNull())
    .execute();
  await db.schema.createIndex('totp_recovery_codes_user').on('totp_recovery_codes').column('user_id').execute();
  // Password checked, code still to come: the browser holds the token (cookie), we keep its hash.
  await db.schema.createTable('mfa_challenges')
    .addColumn('token_hash', 'text', (c) => c.primaryKey())
    .addColumn('user_id', 'text', (c) => c.notNull().references('users.id').onDelete('cascade'))
    .addColumn('attempts', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('created_at', 'text', (c) => c.notNull())
    .addColumn('expires_at', 'text', (c) => c.notNull())
    .addColumn('used_at', 'text')
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('mfa_challenges').execute();
  await db.schema.dropTable('totp_recovery_codes').execute();
  await db.schema.dropTable('totp_credentials').execute();
}
