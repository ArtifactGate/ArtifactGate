import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import type { Ctx } from '@/domain/ctx';
import { readiness } from '@/ops/health';
import { testCtx } from './helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
let blobDir: string;
beforeEach(async () => { ({ ctx, cleanup, blobDir } = await testCtx()); });
afterEach(async () => cleanup());

describe('readiness', () => {
  it('is ready when the database answers and storage is writable', async () => {
    expect(await readiness(ctx)).toEqual({ ok: true, checks: { database: true, storage: true } });
  });

  it('reports a storage folder that cannot be written', async () => {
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
});
