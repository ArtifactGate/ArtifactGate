import pino from 'pino';
import { loadConfig } from '@/config';
import { createDb } from '@/db';
import { migrateToLatest } from '@/db/migrate';
import type { Ctx } from '@/domain/ctx';
import { createBlobStore } from '@/storage/local-blob-store';

let ctxPromise: Promise<Ctx> | undefined;

/** Process-wide context, built once: config → DB (migrated) → blob store → logger. */
export function getCtx(): Promise<Ctx> {
  ctxPromise ??= (async () => {
    const config = loadConfig(process.env);
    const db = createDb(config.db);
    await migrateToLatest(db);
    return { config, db, blobs: createBlobStore(config.storage), log: pino({ level: process.env.LOG_LEVEL ?? 'info' }) };
  })();
  ctxPromise.catch(() => (ctxPromise = undefined)); // retry on next request after a failed boot
  return ctxPromise;
}
