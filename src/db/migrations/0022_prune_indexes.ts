import { MysqlAdapter, sql, type Kysely } from 'kysely';

/** Indexes for the deletes and filters that otherwise scan: daily prunes, every sign-in start, the audit actor filter. */
export async function up(db: Kysely<unknown>): Promise<void> {
  // rate_hits.at is an integer: on an upgrade the MySQL plugin doesn't know this table's types and would prefix it
  // like text (`at(255)`), which MySQL refuses for a number. Written out for MySQL; the others take the builder.
  if (db.getExecutor().adapter instanceof MysqlAdapter) await sql`create index rate_hits_at_idx on rate_hits (at)`.execute(db);
  else await db.schema.createIndex('rate_hits_at_idx').on('rate_hits').column('at').execute();
  await db.schema.createIndex('login_attempts_created_idx').on('login_attempts').column('created_at').execute();
  await db.schema.createIndex('audit_events_actor_at_idx').on('audit_events').columns(['actor_id', 'at']).execute();
  await db.schema.createIndex('sessions_expires_idx').on('sessions').column('expires_at').execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  const mysql = db.getExecutor().adapter instanceof MysqlAdapter; // only MySQL names the table (`drop index … on t`)
  for (const [name, table] of [['rate_hits_at_idx', 'rate_hits'], ['login_attempts_created_idx', 'login_attempts'], ['audit_events_actor_at_idx', 'audit_events'], ['sessions_expires_idx', 'sessions']]) {
    await (mysql ? db.schema.dropIndex(name).on(table) : db.schema.dropIndex(name)).execute();
  }
}
