import crypto from 'node:crypto';
import { recordAudit } from './audit';
import type { AnyActor, Ctx } from './ctx';
import { InvalidInput } from './errors';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Find-or-create a user by email (lowercased). Optionally promote to instance admin. Never demotes. */
export async function ensureUser(ctx: Ctx, actor: AnyActor, input: { email: string; name?: string; instanceAdmin?: boolean }): Promise<{ id: string; created: boolean }> {
  const email = input.email.trim().toLowerCase();
  if (!EMAIL.test(email)) throw new InvalidInput('invalid email', 'email');
  const existing = await ctx.db.selectFrom('users').select(['id', 'is_instance_admin']).where('email', '=', email).executeTakeFirst();
  if (existing) {
    if (input.instanceAdmin && Number(existing.is_instance_admin) !== 1) {
      await ctx.db.updateTable('users').set({ is_instance_admin: 1 }).where('id', '=', existing.id).execute();
      await recordAudit(ctx, { actor, action: 'user.promoted_instance_admin', targetType: 'user', targetId: existing.id });
    }
    return { id: existing.id, created: false };
  }
  const id = crypto.randomUUID();
  await ctx.db.transaction().execute(async (trx) => {
    await trx.insertInto('users').values({
      id, email, name: input.name?.trim() || email.split('@')[0], status: 'active',
      is_instance_admin: input.instanceAdmin ? 1 : 0, created_at: new Date().toISOString(),
    }).execute();
    await recordAudit(ctx, { actor, action: 'user.created', targetType: 'user', targetId: id, metadata: { email, instanceAdmin: !!input.instanceAdmin } }, trx);
  });
  return { id, created: true };
}
