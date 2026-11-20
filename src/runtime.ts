import pino from 'pino';
import { bootstrapIdpFromEnv } from '@/auth/idps';
import { loadConfig } from '@/config';
import { createDb } from '@/db';
import { migrateToLatest } from '@/db/migrate';
import type { Ctx } from '@/domain/ctx';
import { createBlobStore } from '@/storage/local-blob-store';

let ctxPromise: Promise<Ctx> | undefined;

/** Process-wide context, built once: config → DB (migrated) → blob store → logger → IdP from OIDC_* env (idempotent). */
export function getCtx(): Promise<Ctx> {
  ctxPromise ??= (async () => {
    const config = loadConfig(process.env);
    const log = pino({ level: process.env.LOG_LEVEL ?? 'info' });
    const db = createDb(config.db, { onPoolError: (err) => log.warn({ err }, 'postgres pool: idle client error (reconnects on next query)') });
    try {
      await migrateToLatest(db);
      const ctx: Ctx = { config, db, blobs: createBlobStore(config.storage), log };
      await bootstrapIdpFromEnv(ctx);
      return ctx;
    } catch (e) {
      await db.destroy().catch(() => {}); // a failed boot must not leave its connection pool behind (retries would pile them up)
      throw e;
    }
  })();
  ctxPromise.catch(() => (ctxPromise = undefined)); // retry on next request after a failed boot
  return ctxPromise;
}
