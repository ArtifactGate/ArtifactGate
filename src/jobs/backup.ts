import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { sql } from 'kysely';
import type { Config } from '@/config';
import type { Ctx } from '@/domain/ctx';
import type { BlobStore } from '@/storage/blob-store';
import { openBlobStore } from '@/storage';

const run = promisify(execFile);

/**
 * libpq environment for pg_dump / pg_restore from DATABASE_URL: the password never appears on a command line (`ps`)
 * or in an error message, and URL query options (sslmode, options) map to their PG* variables.
 */
export function pgEnv(url: string): NodeJS.ProcessEnv {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error('DATABASE_URL is not a postgres:// URL the PostgreSQL tools can use'); // never echo it: it holds the password
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PGHOST: decodeURIComponent(u.hostname).replace(/^\[(.*)\]$/, '$1'), // IPv6 without the URL brackets
    PGPORT: u.port || '5432',
    PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: decodeURIComponent(u.pathname.replace(/^\//, '')),
  };
  const map: Record<string, string> = { sslmode: 'PGSSLMODE', options: 'PGOPTIONS', application_name: 'PGAPPNAME', sslrootcert: 'PGSSLROOTCERT', host: 'PGHOST' };
  for (const [k, v] of u.searchParams) if (map[k]) env[map[k]] = v;
  if (u.searchParams.get('ssl') === 'true' && !env.PGSSLMODE) env.PGSSLMODE = 'require'; // node-postgres style
  return env;
}

/**
 * mysqldump / mysql from DATABASE_URL: host, port, user and database as arguments, the password only in the child's
 * environment (MYSQL_PWD: never on a command line or in an error message).
 */
export function mysqlArgs(url: string): { args: string[]; env: NodeJS.ProcessEnv; database: string } {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error('DATABASE_URL is not a mysql:// URL the MySQL tools can use'); // never echo it: it holds the password
  }
  const database = decodeURIComponent(u.pathname.replace(/^\//, ''));
  return {
    args: ['--host', decodeURIComponent(u.hostname).replace(/^\[(.*)\]$/, '$1'), '--port', u.port || '3306', '--user', decodeURIComponent(u.username), '--default-character-set=utf8mb4'],
    env: { ...process.env, MYSQL_PWD: decodeURIComponent(u.password) },
    database,
  };
}

/** A pg tool failure without echoing the command line (it would carry the database name and host). */
const pgFail = (tool: string, e: NodeJS.ErrnoException & { stderr?: string }) =>
  new Error(e.code === 'ENOENT'
    ? `${tool} not found: install the ${tool.startsWith('pg_') ? 'PostgreSQL' : 'MySQL/MariaDB'} client tools${tool === 'pg_dump' ? ' (or run scripts/backup.sh, which uses the postgres container)' : ''}`
    : `${tool} failed: ${(e.stderr ?? '').trim().split('\n').slice(-3).join(' ') || 'see its output'}`);
const BLOB = /^[0-9a-f]{64}$/;

export type BackupManifest = { format: 1; createdAt: string; dialect: Config['db']['dialect']; database: string; files: number };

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

/** Object storage (S3): the same `storage/<aa>/<sha>` layout, read through the store. */
async function exportBlobs(store: BlobStore, to: string): Promise<number> {
  let n = 0;
  for await (const { sha } of store.list()) {
    const file = path.join(to, sha.slice(0, 2), sha);
    n++;
    if (await fs.access(file).then(() => true, () => false)) continue; // immutable: already copied in the first pass
    const bytes = await store.get(sha);
    if (!bytes) { n--; continue; } // deleted by GC since listing
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== sha) throw new Error(`stored file ${sha} is damaged (its content doesn't match its name): run admin check`);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, bytes, { flag: 'wx' }).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'EEXIST') throw e; });
  }
  return n;
}

async function* backupFiles(from: string): AsyncGenerator<{ sha: string; file: string }> {
  for (const d of await fs.readdir(from).catch(() => [] as string[])) {
    if (!/^[0-9a-f]{2}$/.test(d)) continue;
    for (const name of await fs.readdir(path.join(from, d))) if (BLOB.test(name)) yield { sha: name, file: path.join(from, d, name) };
  }
}

/** Every file in the backup hashes to its name: checked before restore touches the database or the store. */
async function verifyBackupFiles(from: string): Promise<void> {
  for await (const { sha, file } of backupFiles(from)) {
    const h = crypto.createHash('sha256');
    for await (const chunk of (await fs.open(file)).createReadStream()) h.update(chunk as Buffer);
    if (h.digest('hex') !== sha) throw new Error(`backup file ${sha.slice(0, 2)}/${sha} is damaged (its content doesn't match its name); nothing was restored`);
  }
}

async function importBlobs(from: string, store: BlobStore): Promise<number> {
  let n = 0;
  for await (const { sha, file } of backupFiles(from)) {
    if (!(await store.has(sha))) await store.put(await fs.readFile(file)); // content-addressed: present = same bytes
    n++;
  }
  return n;
}

const saveBlobs = (ctx: Ctx, to: string) => (ctx.config.storage.driver === 'local' ? copyBlobs(ctx.config.storage.path, to) : exportBlobs(ctx.blobs, to));

/**
 * A consistent backup in `outDir` (must not exist yet), safe while the app runs:
 * 1. stored files (everything the database can reference right now, including files GC may purge next),
 * 2. the database (SQLite: `VACUUM INTO`, a transactionally consistent copy; Postgres: `pg_dump --format=custom`),
 * 3. stored files again (picks up files uploaded meanwhile: they are younger than GC's 1 h grace, so still there),
 * 4. `manifest.json` last: a folder without it is an unfinished backup, and restore refuses it.
 * On failure the half-written folder is removed.
 */
export async function backup(ctx: Ctx, outDir: string): Promise<BackupManifest> {
  await fs.mkdir(path.dirname(path.resolve(outDir)), { recursive: true });
  await fs.mkdir(outDir); // refuses an existing folder: never mixes two backups
  try {
    return await writeBackup(ctx, outDir);
  } catch (e) {
    await fs.rm(outDir, { recursive: true, force: true });
    throw e;
  }
}

async function writeBackup(ctx: Ctx, outDir: string): Promise<BackupManifest> {
  await saveBlobs(ctx, path.join(outDir, 'storage'));
  let database: string;
  if (ctx.config.db.dialect === 'sqlite') {
    database = 'artifactgate.sqlite';
    await sql`vacuum into ${path.resolve(outDir, database)}`.execute(ctx.db);
  } else if (ctx.config.db.dialect === 'mysql') {
    database = 'artifactgate.mysql.sql';
    // --single-transaction: a consistent snapshot without locking (InnoDB). The dump file is written by us, not by a
    // shell redirect, so nothing passes through a shell.
    const m = mysqlArgs(ctx.config.db.url);
    // MySQL's own mysqldump (8.0+) only, MariaDB's has neither option:
    // - it reads column histograms from a table MariaDB doesn't have: off, we don't need them;
    // - on a server with GTIDs on (MySQL 9.7 by default, many managed 8.x), --single-transaction otherwise takes
    //   FLUSH TABLES WITH READ LOCK, which needs RELOAD/FLUSH_TABLES the app user lacks; the dump would also
    //   carry SET @@GLOBAL.GTID_PURGED, which a restore as that user can't run. An app backup needs neither.
    const tool = await run('mysqldump', ['--version'], { env: m.env }).then((r) => r.stdout, (e) => { throw pgFail('mysqldump', e); });
    const mysqlOnly = /mariadb/i.test(tool) ? [] : ['--column-statistics=0', '--set-gtid-purged=OFF'];
    await run('mysqldump', [...m.args, ...mysqlOnly, '--single-transaction', '--skip-lock-tables', '--routines', '--hex-blob', `--result-file=${path.join(outDir, database)}`, m.database], { env: m.env, maxBuffer: 1 << 20 })
      .catch((e) => { throw pgFail('mysqldump', e); });
  } else {
    database = 'artifactgate.pgdump';
    await run('pg_dump', ['--format=custom', '--no-owner', '--file', path.join(outDir, database)], { env: pgEnv(ctx.config.db.url) })
      .catch((e) => { throw pgFail('pg_dump', e); });
  }
  const files = await saveBlobs(ctx, path.join(outDir, 'storage'));
  const manifest: BackupManifest = { format: 1, createdAt: new Date().toISOString(), dialect: ctx.config.db.dialect, database, files };
  await fs.writeFile(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

/**
 * Restores a backup made by `backup`. Run it with the app **stopped**. SQLite: the database file is replaced (refused
 * when one exists, unless `force`). Postgres: `pg_restore --clean --if-exists` into DATABASE_URL (`force` required,
 * since it drops what is there). Stored files are copied in (existing ones kept: same name = same content).
 */
/**
 * Empties the schema the app uses before a restore: `pg_restore --clean` only drops what is in the dump, so tables a
 * newer version added would survive, and the restored migration list wouldn't know them (the next migrate fails).
 */
async function resetSchema(url: string): Promise<void> {
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const schema = (await client.query<{ s: string }>('select current_schema() as s')).rows[0].s;
    const q = `"${schema.replaceAll('"', '""')}"`;
    await client.query(`drop schema ${q} cascade`);
    await client.query(`create schema ${q}`);
  } finally {
    await client.end();
  }
}

/** Same as resetSchema for MySQL: drop every table of the app's database (a newer version's tables included). */
async function resetMysqlDatabase(url: string): Promise<void> {
  const { default: mysql } = await import('mysql2/promise');
  const conn = await mysql.createConnection({ uri: url });
  try {
    const [rows] = await conn.query('select table_name as t from information_schema.tables where table_schema = database()');
    await conn.query('set foreign_key_checks = 0');
    for (const r of rows as { t: string }[]) await conn.query(`drop table \`${r.t.replaceAll('`', '``')}\``);
    await conn.query('set foreign_key_checks = 1');
  } finally {
    await conn.end();
  }
}

export async function restoreBackup(config: Config, fromDir: string, opts: { force?: boolean } = {}): Promise<BackupManifest> {
  const manifest = JSON.parse(await fs.readFile(path.join(fromDir, 'manifest.json'), 'utf8')) as BackupManifest;
  if (manifest.format !== 1) throw new Error(`unknown backup format ${String(manifest.format)}`);
  if (manifest.dialect !== config.db.dialect) throw new Error(`backup is ${manifest.dialect}, this server uses ${config.db.dialect}`);
  await verifyBackupFiles(path.join(fromDir, 'storage'));
  if (config.db.dialect === 'sqlite') {
    const target = path.resolve(config.db.url.replace(/^file:/, ''));
    const exists = await fs.access(target).then(() => true, () => false);
    if (exists && !opts.force) throw new Error(`${target} exists: stop the app and pass --force to replace it`);
    await fs.mkdir(path.dirname(target), { recursive: true });
    // Copy next to it, flush, then swap in one rename: a failed copy leaves the old database untouched.
    const tmp = `${target}.restore-${process.pid}`;
    await fs.copyFile(path.join(fromDir, manifest.database), tmp);
    const fh = await fs.open(tmp, 'r+');
    await fh.sync().finally(() => fh.close());
    await fs.rename(tmp, target);
    for (const suffix of ['-wal', '-shm']) await fs.rm(`${target}${suffix}`, { force: true }); // the old file's journal
  } else if (config.db.dialect === 'mysql') {
    if (!opts.force) throw new Error('restoring into MySQL replaces its tables: stop the app and pass --force');
    await resetMysqlDatabase(config.db.url);
    const m = mysqlArgs(config.db.url);
    // The dump goes in on stdin (no shell): mysql reads statements from it.
    await new Promise<void>((resolve, reject) => {
      const child = execFile('mysql', [...m.args, m.database], { env: m.env, maxBuffer: 1 << 20 }, (e, _out, stderr) => (e ? reject(Object.assign(e, { stderr })) : resolve()));
      import('node:fs').then(({ createReadStream }) => createReadStream(path.join(fromDir, manifest.database)).pipe(child.stdin!), reject);
    }).catch((e) => { throw pgFail('mysql', e); });
  } else {
    if (!opts.force) throw new Error('restoring into Postgres replaces its tables: stop the app and pass --force');
    await resetSchema(config.db.url);
    // --dbname from the environment (PGDATABASE …): no credentials on the command line.
    await run('pg_restore', ['--no-owner', '--dbname', pgEnv(config.db.url).PGDATABASE!, path.join(fromDir, manifest.database)], { env: pgEnv(config.db.url) })
      .catch((e) => { throw pgFail('pg_restore', e); });
  }
  if (config.storage.driver === 'local') await copyBlobs(path.join(fromDir, 'storage'), config.storage.path);
  else await importBlobs(path.join(fromDir, 'storage'), openBlobStore(config.storage));
  return manifest;
}
