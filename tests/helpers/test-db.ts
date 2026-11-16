import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import pg from 'pg';
import type { Kysely } from 'kysely';
import { createDb } from '@/db';
import { migrateToLatest } from '@/db/migrate';
import type { DB } from '@/db/types';

/** Fresh migrated DB on the dialect chosen by TEST_DB_DIALECT (sqlite default). */
/** `dialect`/`url` let code that opens its own connection (e.g. getCtx via env) reach the same database. */
export async function testDb(): Promise<{ db: Kysely<DB>; cleanup: () => Promise<void>; dialect: 'postgres' | 'sqlite'; url: string }> {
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
