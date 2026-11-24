import type { Kysely } from 'kysely';

/**
 * Running several replicas: rate-limit hits shared through the database (RATE_LIMIT_STORE=database), and one row per
 * background job so only one replica runs it per interval (src/ops/jobs.ts).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.createTable('rate_hits')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('bucket', 'text', (c) => c.notNull()) // `<limit>:<key>` (key = token id, user id, IP, …)
    .addColumn('at', 'bigint', (c) => c.notNull()) // epoch ms
    .execute();
  await db.schema.createIndex('rate_hits_bucket_at_idx').on('rate_hits').columns(['bucket', 'at']).execute();
  await db.schema.createTable('job_runs')
    .addColumn('name', 'text', (c) => c.primaryKey())
    .addColumn('holder', 'text') // replica that holds the run lease
    .addColumn('lease_until', 'text') // a crashed run frees the job when this passes
    .addColumn('last_started_at', 'text')
    .addColumn('last_finished_at', 'text')
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('job_runs').execute();
  await db.schema.dropTable('rate_hits').execute();
}
