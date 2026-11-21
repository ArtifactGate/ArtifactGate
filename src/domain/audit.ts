import crypto from 'node:crypto';
import type { Kysely, Transaction } from 'kysely';
import type { DB } from '@/db/types';
import { isSystem, type AnyActor, type Ctx } from './ctx';

export type AuditInput = {
  actor: AnyActor;
  action: string;
  targetType?: string;
  targetId?: string;
  entityId?: string;
  metadata?: object;
};

const row = (e: AuditInput) => {
  const a = e.actor;
  const [actorType, actorId] = isSystem(a) ? (['system', null] as const) : a.tokenId ? (['token', a.tokenId] as const) : (['user', a.userId] as const);
  return {
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    actor_type: actorType,
    actor_id: actorId,
    action: e.action,
    target_type: e.targetType ?? null,
    target_id: e.targetId ?? null,
    entity_id: e.entityId ?? null,
    ip: isSystem(a) ? null : a.ip ?? null,
    metadata: JSON.stringify(isSystem(a) || !a.tokenId ? e.metadata ?? {} : { userId: a.userId, ...e.metadata }),
  };
};

export async function recordAudit(ctx: Ctx, e: AuditInput, trx?: Transaction<DB>): Promise<void> {
  const db: Kysely<DB> = trx ?? ctx.db;
  await db.insertInto('audit_events').values(row(e)).execute();
}

/** Many events in multi-row inserts (100 rows × 10 values each: within every dialect's parameter limit). */
export async function recordAuditMany(ctx: Ctx, events: AuditInput[], trx?: Transaction<DB>): Promise<void> {
  const db: Kysely<DB> = trx ?? ctx.db;
  for (let i = 0; i < events.length; i += 100) await db.insertInto('audit_events').values(events.slice(i, i + 100).map(row)).execute();
}
