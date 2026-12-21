import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Kysely, SqliteDialect, type DatabaseConnection, type Driver } from 'kysely';
import { createPgPool } from '@/db';
import fs from 'node:fs';
import type { Ctx } from '@/domain/ctx';
import { readiness } from '@/ops/health';
import { testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
let blobDir: string;
beforeEach(async () => { ({ ctx, cleanup, blobDir } = await testCtx()); });
afterEach(async () => cleanup());

describe('readiness', () => {
  it('is ready when the database answers and storage is writable', async () => {
    expect(await readiness(ctx)).toEqual({ ok: true, checks: { database: true, storage: true } });
  });

  // Root ignores the folder's mode, so the check can't fail there (Woodpecker CI steps run as root).
  it.skipIf(process.getuid?.() === 0)('reports a storage folder that cannot be written', async () => {
    fs.chmodSync(blobDir, 0o500);
    try {
      expect(await readiness(ctx)).toEqual({ ok: false, checks: { database: true, storage: false } });
    } finally {
      fs.chmodSync(blobDir, 0o700);
    }
  });

  it('creates a missing storage folder like the first write would', async () => {
    fs.rmSync(blobDir, { recursive: true, force: true });
    expect((await readiness(ctx)).checks.storage).toBe(true);
  });

  it('reports a database that does not answer', async () => {
    await ctx.db.destroy();
    expect(await readiness(ctx)).toEqual({ ok: false, checks: { database: false, storage: true } });
  });

  it('gives up on a database that hangs, and logs why', async () => {
    const conn: DatabaseConnection = { executeQuery: () => new Promise<never>(() => {}), streamQuery: () => { throw new Error('unused'); } };
    const driver: Driver = {
      init: async () => {}, acquireConnection: async () => conn, beginTransaction: async () => {},
      commitTransaction: async () => {}, rollbackTransaction: async () => {}, releaseConnection: async () => {}, destroy: async () => {},
    };
    class HangingDialect extends SqliteDialect { createDriver() { return driver; } }
    const hung = new Kysely<never>({ dialect: new HangingDialect({ database: {} as never }) });
    const warn = vi.spyOn(ctx.log, 'warn');
    const started = Date.now();
    const r = await readiness({ ...ctx, db: hung as never }, { timeoutMs: 50 });
    expect(r).toEqual({ ok: false, checks: { database: false, storage: true } });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ check: 'database' }), 'readiness check failed');
  });
});

describe('createPgPool', () => {
  it('handles an idle client error instead of crashing the process', async () => {
    const seen: Error[] = [];
    const pool = createPgPool('postgres://nobody@127.0.0.1:1/none', (e) => seen.push(e));
    const err = new Error('terminating connection due to administrator command');
    expect(() => pool.emit('error', err)).not.toThrow(); // no listener → EventEmitter throws (uncaughtException)
    expect(seen).toEqual([err]);
    await pool.end();
  });
});
