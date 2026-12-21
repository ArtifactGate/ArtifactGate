import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pino from 'pino';
import type { Ctx } from '@/domain/ctx';
import { createDb } from '@/db';
import { publishArtifact } from '@/domain/artifacts';
import { checkIntegrity } from '@/jobs/integrity';
import { supportBundle } from '@/jobs/support-bundle';
import { backup, restoreBackup } from '@/jobs/backup';
import { sql } from 'kysely';
import { createBlobStore } from '@/storage/local-blob-store';
import { run, runRestore } from '../../scripts/admin.mts';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
let blobDir: string;
let out: string[];
const io = { log: (s: string) => out.push(s) };
beforeEach(async () => {
  out = [];
  ({ ctx, cleanup, blobDir } = await testCtx({ password: { pepper: 'p'.repeat(32), version: 1 } }));
  const s = seed(ctx.db);
  await s.user('m');
  await s.entity('e1', 'm');
  await s.member('e1', 'm', 'admin');
});
afterEach(async () => cleanup());

const pub = (title: string, body: string) => publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', title, kind: 'html', files: [{ path: 'index.html', content: body, encoding: 'utf8' }] });
const blobFile = (sha: string) => path.join(blobDir, sha.slice(0, 2), sha);

describe('integrity check', () => {
  it('reports missing and corrupt files with the versions that use them', async () => {
    const a = await pub('A', '<p>a</p>');
    const b = await pub('B', '<p>b</p>');
    const [fa] = await ctx.db.selectFrom('version_files').select('blob_sha256').where('version_id', '=', a.version.id).execute();
    const [fb] = await ctx.db.selectFrom('version_files').select('blob_sha256').where('version_id', '=', b.version.id).execute();
    expect(await checkIntegrity(ctx)).toEqual({ checked: 2, missing: [], corrupt: [] });
    fs.rmSync(blobFile(fa.blob_sha256));
    fs.writeFileSync(blobFile(fb.blob_sha256), 'tampered');
    const r = await checkIntegrity(ctx);
    expect(r.missing).toEqual([{ sha: fa.blob_sha256, versions: [{ artifactId: a.artifact.id, version: 1, path: 'index.html' }] }]);
    expect(r.corrupt.map((c) => c.sha)).toEqual([fb.blob_sha256]);
    expect((await checkIntegrity(ctx, { verifyHashes: false })).corrupt).toEqual([]); // --fast only checks presence
    expect(await run(['check'], ctx, io)).toBe(1);
    expect(out.at(-1)).toBe('check: 2 file(s), 1 missing, 1 corrupt');
  });
});

describe('support bundle', () => {
  it('has versions, settings in use and counts, and no secrets or personal data', async () => {
    await pub('Secret plan', '<p>confidential</p>');
    const b = await supportBundle(ctx);
    expect(b).toMatchObject({ config: { dialect: ctx.config.db.dialect, passwords: true }, counts: { users: 1, artifacts: 1, versions: 1 }, integrity: { checked: 1, missing: 0 } });
    const text = JSON.stringify(b);
    for (const leak of [ctx.config.appSecret, 'p'.repeat(32), 'm@x.com', 'Secret plan', 'confidential', ctx.config.db.url]) expect(text).not.toContain(leak);
  });
});

describe('backup / restore', () => {
  it('pg tools get the connection from PG* variables, never the URL with its password', async () => {
    const { pgEnv } = await import('@/jobs/backup');
    const env = pgEnv('postgres://ag%40x:s%3Acret@db.internal:6543/ag_prod?sslmode=require&options=-c%20search_path%3Dapp');
    expect(env).toMatchObject({ PGHOST: 'db.internal', PGPORT: '6543', PGUSER: 'ag@x', PGPASSWORD: 's:cret', PGDATABASE: 'ag_prod', PGSSLMODE: 'require', PGOPTIONS: '-c search_path=app' });
    expect(pgEnv('postgres://u:p@[::1]:5432/db').PGHOST).toBe('::1');
    expect(pgEnv('postgres://u:p@x/db?host=/var/run/postgresql&ssl=true')).toMatchObject({ PGHOST: '/var/run/postgresql', PGSSLMODE: 'require' });
    const err = (() => { try { pgEnv('not a url with s3cretpw'); } catch (e) { return String(e); } return ''; })();
    expect(err).toMatch(/not a postgres:\/\/ URL/);
    expect(err).not.toContain('s3cretpw');
  });

  it('a failed backup leaves no folder behind', async () => {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ag-bk-')), 'b1');
    // A database that fails mid-backup (SQLite: the VACUUM; Postgres: the dump's connection settings).
    const db = new Proxy(ctx.db, { get: (t, k) => (k === 'getExecutor' ? () => { throw new Error('db down'); } : Reflect.get(t, k)) });
    const broken = { ...ctx, db, config: { ...ctx.config, db: { ...ctx.config.db, url: ctx.config.db.dialect === 'sqlite' ? ctx.config.db.url : 'not-a-url' } } };
    await expect(backup(broken, dir)).rejects.toThrow();
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('backup refuses an existing folder', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-bk-'));
    await expect(backup(ctx, dir)).rejects.toThrow(/EEXIST/);
  });

  it.skipIf(!!process.env.TEST_DB_DIALECT && process.env.TEST_DB_DIALECT !== 'sqlite')('SQLite: backup while running, lose everything, restore, check passes', async () => {
    const a = await pub('Keep me', '<p>kept</p>');
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ag-bk-')), 'b1');
    expect(await run(['backup', '--out', dir], ctx, io)).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))).toMatchObject({ format: 1, dialect: 'sqlite', files: 1 });

    // Disaster: the database and every stored file are gone. Restore into fresh locations.
    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-restore-'));
    const config = { ...ctx.config, db: { dialect: 'sqlite' as const, url: `file:${path.join(fresh, 'db', 'ag.db')}` }, storage: { driver: 'local' as const, path: path.join(fresh, 'files') } };
    const open = async () => ({ ...ctx, config, db: createDb(config.db), blobs: createBlobStore(config.storage), log: pino({ level: 'silent' }) });
    expect(await runRestore(['--from', dir], config, open, io)).toBe(0);
    expect(out.at(-1)).toBe('check: 1 file(s), 0 missing, 0 corrupt');
    const restored = await open();
    try {
      expect(await restored.db.selectFrom('artifacts').select('title').where('id', '=', a.artifact.id).executeTakeFirst()).toEqual({ title: 'Keep me' });
    } finally {
      await restored.db.destroy();
    }
    // A second restore over existing data needs --force.
    expect(await runRestore(['--from', dir], config, open, io)).toBe(1);
    expect(out.at(-1)).toMatch(/exists: stop the app and pass --force/);
  });

  it.skipIf(process.env.TEST_DB_DIALECT !== 'postgres')('Postgres: backup writes a pg_dump archive and the files', async () => {
    await pub('Keep me', '<p>kept</p>');
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ag-bk-')), 'b1');
    const m = await backup(ctx, dir);
    expect(m).toMatchObject({ dialect: 'postgres', database: 'artifactgate.pgdump', files: 1 });
    expect(fs.readFileSync(path.join(dir, m.database)).subarray(0, 5).toString()).toBe('PGDMP'); // custom-format header
  });

  it.skipIf(process.env.TEST_DB_DIALECT !== 'mysql')('MySQL: backup with mysqldump, lose the tables, restore with mysql, data back', async () => {
    const a = await pub('Keep me', '<p>kept</p>');
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ag-bk-')), 'b1');
    const m = await backup(ctx, dir);
    expect(m).toMatchObject({ dialect: 'mysql', database: 'artifactgate.mysql.sql', files: 1 });
    const dump = fs.readFileSync(path.join(dir, m.database), 'utf8');
    expect(dump).toContain('CREATE TABLE `artifacts`');
    expect(dump).not.toContain('artifactgate:artifactgate'); // no credentials in the dump
    // Disaster: every table gone, a stray table from "a newer version" left behind.
    await sql`drop table artifact_search`.execute(ctx.db);
    await sql`create table newer_feature (id varchar(10))`.execute(ctx.db);
    await expect(restoreBackup(ctx.config, dir)).rejects.toThrow(/pass --force/);
    await restoreBackup(ctx.config, dir, { force: true });
    expect(await ctx.db.selectFrom('artifacts').select('title').where('id', '=', a.artifact.id).executeTakeFirst()).toEqual({ title: 'Keep me' });
    const tables = (await sql<{ t: string }>`select table_name as t from information_schema.tables where table_schema = database()`.execute(ctx.db)).rows.map((r) => r.t);
    expect(tables).toContain('artifact_search');
    expect(tables).not.toContain('newer_feature');
  });
});
