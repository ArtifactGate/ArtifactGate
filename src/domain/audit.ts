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

export async function recordAudit(ctx: Ctx, e: AuditInput, trx?: Transaction<DB>): Promise<void> {
  const db: Kysely<DB> = trx ?? ctx.db;
  const a = e.actor;
  const [actorType, actorId] = isSystem(a) ? (['system', null] as const) : a.tokenId ? (['token', a.tokenId] as const) : (['user', a.userId] as const);
  await db.insertInto('audit_events').values({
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
  }).execute();
}
