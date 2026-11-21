import fs from 'node:fs/promises';
import path from 'node:path';
import { sql } from 'kysely';
import type { Ctx } from '@/domain/ctx';

/** A readiness probe must answer before the orchestrator's own timeout (k8s default 1 s, compose 5 s). */
export const READY_TIMEOUT_MS = 2000;

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not answer within ${ms} ms`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Ready = the database answers and the storage folder takes a write, each within `timeoutMs`.
 * Used by GET /readyz. Failures are logged (the response only says which check failed).
 */
export async function readiness(
  ctx: Ctx,
  opts: { timeoutMs?: number } = {},
): Promise<{ ok: boolean; checks: { database: boolean; storage: boolean } }> {
  const ms = opts.timeoutMs ?? READY_TIMEOUT_MS;
  const check = (name: string, run: () => Promise<unknown>) =>
    withTimeout(run(), ms, name).then(
      () => true,
      (err: unknown) => {
        ctx.log.warn({ err, check: name }, 'readiness check failed');
        return false;
      },
    );
  const [database, storage] = await Promise.all([
    check('database', () => sql`select 1`.execute(ctx.db)),
    check('storage', async () => {
      // S3: list one key (bucket exists, credentials and ListBucket work; a timeout or any error is "not ready").
      const st = ctx.config.storage;
      if (st.driver !== 'local') return ctx.blobs.check?.();
      const probe = path.join(st.path, `.ready-${process.pid}`);
      await fs.mkdir(st.path, { recursive: true });
      await fs.writeFile(probe, '');
      await fs.rm(probe, { force: true });
    }),
  ]);
  return { ok: database && storage, checks: { database, storage } };
}
