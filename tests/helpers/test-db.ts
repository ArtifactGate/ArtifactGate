import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import pg from 'pg';
import mysql from 'mysql2/promise';
import { sql, type Kysely } from 'kysely';
import { createDb } from '@/db';
import { migrateToLatest } from '@/db/migrate';
import type { DB } from '@/db/types';

/** Fresh migrated DB on the dialect chosen by TEST_DB_DIALECT (sqlite default). */
/** `dialect`/`url` let code that opens its own connection (e.g. getCtx via env) reach the same database. */
export async function testDb(): Promise<{ db: Kysely<DB>; cleanup: () => Promise<void>; dialect: 'postgres' | 'sqlite' | 'mysql'; url: string }> {
  if (process.env.TEST_DB_DIALECT === 'mysql') {
    // MySQL DDL is slow (a fresh migrated database costs ~1.5 s), so each worker keeps a pool of migrated `t_…`
    // databases: a test takes a free one, and cleanup empties every table (migrations kept) and hands it back.
    const t = idle.pop() ?? (await freshMysqlDb());
    return {
      db: t.db, dialect: 'mysql', url: t.url,
      cleanup: async () => {
        await t.db.destroy(); // closes whatever the test left open (transactions, connections)
        await emptyTables(t.admin, t.name);
        const db = createDb({ dialect: 'mysql', url: t.url });
        await sql`select 1`.execute(db); // a Kysely that never ran a query ignores destroy(): tests that destroy it expect it gone
        idle.push({ ...t, db });
      },
    };
  }
  if (process.env.TEST_DB_DIALECT === 'postgres') {
    const url = process.env.TEST_DATABASE_URL!;
    const schema = `t_${crypto.randomBytes(6).toString('hex')}`;
    const admin = new pg.Client({ connectionString: url });
    await admin.connect();
    await admin.query(`create schema ${schema}`);
    const u = new URL(url);
    u.searchParams.set('options', `-c search_path=${schema}`);
    const db = createDb({ dialect: 'postgres', url: u.toString() });
    await migrateToLatest(db, { schema });
    return {
      db, dialect: 'postgres', url: u.toString(),
      cleanup: async () => {
        await db.destroy();
        await admin.query(`drop schema ${schema} cascade`);
        await admin.end();
      },
    };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-db-'));
  const url = `file:${path.join(dir, 'test.db')}`;
  const db = createDb({ dialect: 'sqlite', url });
  await migrateToLatest(db);
  return {
    db, dialect: 'sqlite', url,
    cleanup: async () => {
      await db.destroy();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

type MysqlTestDb = { name: string; url: string; db: Kysely<DB>; admin: mysql.Connection };
const idle: MysqlTestDb[] = [];

/**
 * Pool databases are named `t_<created, seconds base36>_<random>`. Vitest ends its workers without `beforeExit`, so
 * the drop below rarely runs; left alone, thousands of leftovers pile up and every information_schema query (Kysely's
 * migrator runs several) slows to seconds. So each worker first drops `t_` databases over an hour old, and the
 * old-style `t_<12 hex>` ones, which carry no date.
 */
const STALE_MS = 3600_000;
let swept: Promise<void> | undefined;
/** In the background on its own connection: a big backlog must not hold up (or time out) the test that started it. */
async function dropStaleMysqlDbs(uri: string): Promise<void> {
  const admin = await mysql.createConnection({ uri });
  try {
    await dropStale(admin);
  } finally {
    await admin.end();
  }
}
async function dropStale(admin: mysql.Connection): Promise<void> {
  const [rows] = await admin.query("select schema_name as n from information_schema.schemata where schema_name like 't\\_%'");
  for (const { n } of rows as { n: string }[]) {
    const m = /^t_([0-9a-z]+)_[0-9a-f]+$/.exec(n);
    const legacy = /^t_[0-9a-f]{12}$/.test(n);
    if (legacy || (m && Date.now() - parseInt(m[1], 36) * 1000 > STALE_MS)) await admin.query(`drop database if exists \`${n}\``).catch(() => {});
  }
}

async function freshMysqlDb(): Promise<MysqlTestDb> {
  const base = new URL(process.env.TEST_DATABASE_URL!);
  const name = `t_${Math.floor(Date.now() / 1000).toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const admin = await mysql.createConnection({ uri: base.toString(), multipleStatements: true });
  swept ??= dropStaleMysqlDbs(base.toString()).catch(() => {}); // best effort
  await admin.query(`create database ${name} character set utf8mb4 collate utf8mb4_bin`);
  const u = new URL(base);
  u.pathname = `/${name}`;
  const db = createDb({ dialect: 'mysql', url: u.toString() });
  await migrateToLatest(db);
  return { name, url: u.toString(), db, admin };
}

/** Deletes every row except Kysely's migration bookkeeping (foreign keys off for the duration). */
async function emptyTables(admin: mysql.Connection, name: string): Promise<void> {
  const [rows] = await admin.query('select table_name as t from information_schema.tables where table_schema = ? and table_name not like ?', [name, 'kysely\\_%']);
  const tables = (rows as { t: string }[]).map((r) => `\`${name}\`.\`${r.t}\``);
  if (!tables.length) return;
  await admin.query(`set foreign_key_checks = 0; ${tables.map((t) => `delete from ${t};`).join(' ')} set foreign_key_checks = 1;`);
}

// One worker = one process: drop its databases when it exits (best effort; leftovers are t_… and safe to drop).
process.once('beforeExit', () => {
  void Promise.all(idle.splice(0).map(async (t) => {
    await t.db.destroy();
    await t.admin.query(`drop database ${t.name}`).catch(() => {});
    await t.admin.end();
  }));
});
