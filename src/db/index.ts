import { Kysely, PostgresDialect, SqliteDialect } from 'kysely';
import pg from 'pg';
import Database from 'better-sqlite3';
import type { Config } from '@/config';
import type { DB } from './types';

/** The DB adapter: one Kysely query path, dialect picked from config. */
export function createDb(cfg: Config['db']): Kysely<DB> {
  if (cfg.dialect === 'postgres') {
    return new Kysely<DB>({ dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: cfg.url }) }) });
  }
  const file = cfg.url.replace(/^file:/, '');
  const sqlite = new Database(file);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');
  return new Kysely<DB>({ dialect: new SqliteDialect({ database: sqlite }) });
}
