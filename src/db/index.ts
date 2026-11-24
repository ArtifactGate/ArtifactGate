import { Kysely, PostgresDialect, SqliteDialect } from 'kysely';
import pg from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { Config } from '@/config';
import type { DB } from './types';
import { createMysqlDb } from './mysql';

/** Called when an idle pooled Postgres connection fails (server restart, network drop). */
export type PoolErrorHandler = (err: Error) => void;

/**
 * The DB adapter: one Kysely query path, dialect picked from config.
 * Postgres: an idle client that dies emits 'error' on the pool; without a listener Node treats it as an
 * uncaught exception. The pool drops that client and opens a new one on the next query, so we only log.
 */
export function createPgPool(url: string, onError?: PoolErrorHandler): pg.Pool {
  const pool = new pg.Pool({ connectionString: url });
  pool.on('error', onError ?? ((err) => console.error('postgres pool: idle client error', err)));
  return pool;
}

export function createDb(cfg: Config['db'], opts: { onPoolError?: PoolErrorHandler } = {}): Kysely<DB> {
  if (cfg.dialect === 'postgres') {
    return new Kysely<DB>({ dialect: new PostgresDialect({ pool: createPgPool(cfg.url, opts.onPoolError) }) });
  }
  if (cfg.dialect === 'mysql') return createMysqlDb(cfg.url);
  const file = cfg.url.replace(/^file:/, '');
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const sqlite = new Database(file);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');
  return new Kysely<DB>({ dialect: new SqliteDialect({ database: sqlite }) });
}
