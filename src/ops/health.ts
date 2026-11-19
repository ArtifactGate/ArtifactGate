import fs from 'node:fs/promises';
import path from 'node:path';
import { sql } from 'kysely';
import type { Ctx } from '@/domain/ctx';

/** Ready = the database answers and the storage folder takes a write. Used by GET /readyz. */
export async function readiness(ctx: Ctx): Promise<{ ok: boolean; checks: { database: boolean; storage: boolean } }> {
  const [database, storage] = await Promise.all([
    sql`select 1`.execute(ctx.db).then(() => true, () => false),
    (async () => {
      const probe = path.join(ctx.config.storage.path, `.ready-${process.pid}`);
      await fs.mkdir(ctx.config.storage.path, { recursive: true });
      await fs.writeFile(probe, '');
      await fs.rm(probe, { force: true });
      return true;
    })().catch(() => false),
  ]);
  return { ok: database && storage, checks: { database, storage } };
}
