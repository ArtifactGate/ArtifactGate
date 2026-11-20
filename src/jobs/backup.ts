import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { sql } from 'kysely';
import type { Config } from '@/config';
import type { Ctx } from '@/domain/ctx';

const run = promisify(execFile);

/**
 * libpq environment for pg_dump / pg_restore from DATABASE_URL: the password never appears on a command line (`ps`)
 * or in an error message, and URL query options (sslmode, options) map to their PG* variables.
 */
export function pgEnv(url: string): NodeJS.ProcessEnv {
  const u = new URL(url);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PGHOST: decodeURIComponent(u.hostname),
    PGPORT: u.port || '5432',
    PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: decodeURIComponent(u.pathname.replace(/^\//, '')),
  };
  const map: Record<string, string> = { sslmode: 'PGSSLMODE', options: 'PGOPTIONS', application_name: 'PGAPPNAME', sslrootcert: 'PGSSLROOTCERT' };
  for (const [k, v] of u.searchParams) if (map[k]) env[map[k]] = v;
  return env;
}

/** A pg tool failure without echoing the command line (it would carry the database name and host). */
const pgFail = (tool: string, e: NodeJS.ErrnoException & { stderr?: string }) =>
  new Error(e.code === 'ENOENT'
    ? `${tool} not found: install the PostgreSQL client tools${tool === 'pg_dump' ? ' (or run scripts/backup.sh, which uses the postgres container)' : ''}`
    : `${tool} failed: ${(e.stderr ?? '').trim().split('\n').slice(-3).join(' ') || 'see its output'}`);
const BLOB = /^[0-9a-f]{64}$/;

export type BackupManifest = { format: 1; createdAt: string; dialect: 'sqlite' | 'postgres'; database: string; files: number };

/** Copies every stored file (skipping in-flight `.tmp` / `.gc` leftovers); existing identical files are kept. */
async function copyBlobs(from: string, to: string): Promise<number> {
  let n = 0;
  const dirs = await fs.readdir(from).catch(() => [] as string[]);
  for (const d of dirs) {
    if (!/^[0-9a-f]{2}$/.test(d)) continue;
    for (const name of await fs.readdir(path.join(from, d))) {
      if (!BLOB.test(name)) continue;
      await fs.mkdir(path.join(to, d), { recursive: true });
      // Content-addressed and immutable: a file already at the target is the same file.
      await fs.copyFile(path.join(from, d, name), path.join(to, d, name), fs.constants.COPYFILE_EXCL).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'EEXIST') throw e;
      });
      n++;
    }
  }
  return n;
}

/**
 * A consistent backup in `outDir` (must not exist yet): the database (SQLite: `VACUUM INTO`, a transactionally
 * consistent copy taken while the app runs; Postgres: `pg_dump --format=custom`, which must be on PATH), then the
 * stored files, then `manifest.json`. The database goes first: files are immutable and GC keeps anything younger
 * than an hour, so every file a backed-up version references is still there when the copy reaches it.
 */
export async function backup(ctx: Ctx, outDir: string): Promise<BackupManifest> {
  await fs.mkdir(path.dirname(path.resolve(outDir)), { recursive: true });
  await fs.mkdir(outDir); // refuses an existing folder: never mixes two backups
  let database: string;
  if (ctx.config.db.dialect === 'sqlite') {
    database = 'artifactgate.sqlite';
    await sql`vacuum into ${path.resolve(outDir, database)}`.execute(ctx.db);
  } else {
    database = 'artifactgate.pgdump';
    await run('pg_dump', ['--format=custom', '--no-owner', '--file', path.join(outDir, database)], { env: pgEnv(ctx.config.db.url) })
      .catch((e) => { throw pgFail('pg_dump', e); });
  }
  const files = await copyBlobs(ctx.config.storage.path, path.join(outDir, 'storage'));
  const manifest: BackupManifest = { format: 1, createdAt: new Date().toISOString(), dialect: ctx.config.db.dialect, database, files };
  await fs.writeFile(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

/**
 * Restores a backup made by `backup`. Run it with the app **stopped**. SQLite: the database file is replaced (refused
 * when one exists, unless `force`). Postgres: `pg_restore --clean --if-exists` into DATABASE_URL (`force` required,
 * since it drops what is there). Stored files are copied in (existing ones kept: same name = same content).
 */
export async function restoreBackup(config: Config, fromDir: string, opts: { force?: boolean } = {}): Promise<BackupManifest> {
  const manifest = JSON.parse(await fs.readFile(path.join(fromDir, 'manifest.json'), 'utf8')) as BackupManifest;
  if (manifest.format !== 1) throw new Error(`unknown backup format ${String(manifest.format)}`);
  if (manifest.dialect !== config.db.dialect) throw new Error(`backup is ${manifest.dialect}, this server uses ${config.db.dialect}`);
  if (config.db.dialect === 'sqlite') {
    const target = path.resolve(config.db.url.replace(/^file:/, ''));
    const exists = await fs.access(target).then(() => true, () => false);
    if (exists && !opts.force) throw new Error(`${target} exists: stop the app and pass --force to replace it`);
    await fs.mkdir(path.dirname(target), { recursive: true });
    for (const suffix of ['-wal', '-shm']) await fs.rm(`${target}${suffix}`, { force: true }); // stale journal of the old file
    await fs.copyFile(path.join(fromDir, manifest.database), target);
  } else {
    if (!opts.force) throw new Error('restoring into Postgres replaces its tables: stop the app and pass --force');
    // --dbname from the environment (PGDATABASE …): no credentials on the command line.
    await run('pg_restore', ['--clean', '--if-exists', '--no-owner', '--dbname', pgEnv(config.db.url).PGDATABASE!, path.join(fromDir, manifest.database)], { env: pgEnv(config.db.url) })
      .catch((e) => { throw pgFail('pg_restore', e); });
  }
  await copyBlobs(path.join(fromDir, 'storage'), config.storage.path);
  return manifest;
}
