import crypto from 'node:crypto';
import type { Kysely, Transaction } from 'kysely';
import type { DB } from '@/db/types';
import { recordAudit } from './audit';
import type { AnyActor, Ctx } from './ctx';
import { InvalidInput } from './errors';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Find-or-create a user by email (lowercased). Optionally promote to instance admin. Never demotes.
 * Pass `trx` to run inside the caller's transaction. If a concurrent writer creates the same email first,
 * returns that user with created=false and does not promote it.
 */
export async function ensureUser(
  ctx: Ctx, actor: AnyActor, input: { email: string; name?: string; instanceAdmin?: boolean }, trx?: Transaction<DB>,
): Promise<{ id: string; created: boolean }> {
  const email = input.email.trim().toLowerCase();
  if (!EMAIL.test(email)) throw new InvalidInput('invalid email', 'email');
  const db: Kysely<DB> = trx ?? ctx.db;
  const existing = await db.selectFrom('users').select(['id', 'is_instance_admin']).where('email', '=', email).executeTakeFirst();
  if (existing) {
    if (input.instanceAdmin && Number(existing.is_instance_admin) !== 1) {
      await db.updateTable('users').set({ is_instance_admin: 1 }).where('id', '=', existing.id).execute();
      await recordAudit(ctx, { actor, action: 'user.promoted_instance_admin', targetType: 'user', targetId: existing.id }, trx);
    }
    return { id: existing.id, created: false };
  }
  const id = crypto.randomUUID();
  const create = async (t: Transaction<DB>) => {
    const r = await t.insertInto('users').values({
      id, email, name: input.name?.trim() || email.split('@')[0], status: 'active',
      is_instance_admin: input.instanceAdmin ? 1 : 0, created_at: new Date().toISOString(),
    }).onConflict((oc) => oc.column('email').doNothing()).returning('id').executeTakeFirst();
    if (!r) return false;
    await recordAudit(ctx, { actor, action: 'user.created', targetType: 'user', targetId: id, metadata: { email, instanceAdmin: !!input.instanceAdmin } }, t);
    return true;
  };
  if (await (trx ? create(trx) : ctx.db.transaction().execute(create))) return { id, created: true };
  const winner = await db.selectFrom('users').select('id').where('email', '=', email).executeTakeFirstOrThrow();
  return { id: winner.id, created: false };
}
