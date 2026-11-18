import type { Kysely } from 'kysely';
import type { Logger } from 'pino';
import type { Config } from '@/config';
import type { DB } from '@/db/types';
import type { BlobStore } from '@/storage/blob-store';
import type { MailTransport } from '@/auth/mailer';
import type { Directory } from '@/google/directory';

/** `mailer` / `directory` override the SMTP transport / Google Directory client built from config (tests). */
export type Ctx = { db: Kysely<DB>; blobs: BlobStore; config: Config; log: Logger; mailer?: MailTransport; directory?: Directory };

/** A user acting directly (browser session) or through an API token. */
export type Actor = {
  userId: string;
  tokenId?: string;
  tokenScope?: 'read' | 'write';
  tokenEntityId?: string;
  tokenProjectId?: string;
  ip?: string;
};

/**
 * Operator actor for the admin CLI only. Bypasses role checks.
 * Never construct or import this from HTTP/MCP code.
 */
export const SYSTEM = Object.freeze({ system: true as const });
export type AnyActor = Actor | typeof SYSTEM;
export const isSystem = (a: AnyActor): a is typeof SYSTEM => 'system' in a;
