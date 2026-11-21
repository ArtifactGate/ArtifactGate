import { lockRow } from '@/db/lock';
import crypto from 'node:crypto';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { DB } from '@/db/types';
import { revokeUserSessions } from '@/auth/sessions';
import { isInstanceAdmin } from './access';
import { recordAudit } from './audit';
import type { Actor, AnyActor, Ctx } from './ctx';
import { Conflict, Forbidden, InvalidInput, NotFound } from './errors';
import { shareUserGuide } from './builtin-docs';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Lowercased, trimmed email; InvalidInput if it doesn't look like one. */
export function normalizeEmail(raw: string): string {
  const email = raw.trim().toLowerCase();
  if (!EMAIL.test(email)) throw new InvalidInput('invalid email', 'email');
  return email;
}

/**
 * Find-or-create a user by email (lowercased). Optionally promote to instance admin. Never demotes.
 * Pass `trx` to run inside the caller's transaction. If a concurrent writer creates the same email first,
 * returns that user with created=false and does not promote it.
 */
export async function ensureUser(
  ctx: Ctx, actor: AnyActor, input: { email: string; name?: string; instanceAdmin?: boolean }, trx?: Transaction<DB>,
): Promise<{ id: string; created: boolean }> {
  const email = normalizeEmail(input.email);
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
    await shareUserGuide(ctx, t, id);
    await recordAudit(ctx, { actor, action: 'user.created', targetType: 'user', targetId: id, metadata: { email, instanceAdmin: !!input.instanceAdmin } }, t);
    return true;
  };
  if (await (trx ? create(trx) : ctx.db.transaction().execute(create))) return { id, created: true };
  const winner = await db.selectFrom('users').select('id').where('email', '=', email).executeTakeFirstOrThrow();
  return { id: winner.id, created: false };
}

export async function requireInstanceAdmin(ctx: Ctx, actor: Actor): Promise<void> {
  if (actor.tokenId || !(await isInstanceAdmin(ctx, actor.userId))) throw new Forbidden('only instance admins can manage users');
}

async function setStatus(ctx: Ctx, actor: Actor, userId: string, status: 'active' | 'deactivated', action: string): Promise<void> {
  await requireInstanceAdmin(ctx, actor);
  if (status === 'deactivated' && userId === actor.userId) throw new Conflict('you cannot deactivate your own account');
  await ctx.db.transaction().execute(async (trx) => {
    if (status === 'deactivated') {
      // Lock every active instance admin row, then count: two admins deactivating each other can't both pass.
      const admins = await trx.selectFrom('users').select('id').where('is_instance_admin', '=', 1).where('status', '=', 'active').orderBy('id').execute();
      for (const a of admins) await lockRow(trx, 'users', a.id); // one at a time in id order: no lock-order deadlock
      const target = await trx.selectFrom('users').select(['is_instance_admin', 'status']).where('id', '=', userId).executeTakeFirst();
      if (target && Number(target.is_instance_admin) === 1 && target.status === 'active') {
        const n = Number((await trx.selectFrom('users').select((eb) => eb.fn.countAll().as('n'))
          .where('is_instance_admin', '=', 1).where('status', '=', 'active').executeTakeFirstOrThrow()).n);
        if (n <= 1) throw new Conflict('cannot deactivate the last instance admin');
      }
    }
    const r = await trx.updateTable('users').set({ status }).where('id', '=', userId).returning(['id', 'kind']).executeTakeFirst();
    if (!r) throw new NotFound('user');
    if (r.kind === 'service') {
      // An instance admin's decision on a service account binds its entity's admins: locked (and its tokens revoked)
      // until an instance admin reactivates it.
      await trx.updateTable('users').set({ service_locked: status === 'deactivated' ? 1 : 0 }).where('id', '=', userId).execute();
      if (status === 'deactivated') await trx.updateTable('api_tokens').set({ revoked_at: new Date().toISOString() }).where('user_id', '=', userId).where('revoked_at', 'is', null).execute();
    }
    await recordAudit(ctx, { actor, action, targetType: 'user', targetId: userId }, trx);
  });
}

export async function deactivateUser(ctx: Ctx, actor: Actor, userId: string): Promise<void> {
  await setStatus(ctx, actor, userId, 'deactivated', 'user.deactivated');
  await revokeUserSessions(ctx, userId, actor);
}

export const reactivateUser = (ctx: Ctx, actor: Actor, userId: string) => setStatus(ctx, actor, userId, 'active', 'user.reactivated');

export async function listUsers(ctx: Ctx, actor: Actor, input: { q?: string } = {}) {
  await requireInstanceAdmin(ctx, actor);
  let q = ctx.db.selectFrom('users').select(['id', 'email', 'name', 'status', 'is_instance_admin', 'can_create_tokens']).orderBy('email');
  const term = input.q?.trim().toLowerCase();
  if (term) {
    const like = `%${term.replace(/[\\%_]/g, '\\$&')}%`;
    q = q.where((eb) => eb.or([sql<boolean>`lower(${eb.ref('email')}) like ${like} escape '\\'`, sql<boolean>`lower(${eb.ref('name')}) like ${like} escape '\\'`]));
  }
  return (await q.execute()).map((u) => ({ id: u.id, email: u.email, name: u.name, status: u.status, isInstanceAdmin: Number(u.is_instance_admin) === 1, canCreateTokens: Number(u.can_create_tokens) === 1 }));
}

/** One user, for the admin user page. */
export async function getUser(ctx: Ctx, actor: Actor, userId: string) {
  await requireInstanceAdmin(ctx, actor);
  const u = await ctx.db.selectFrom('users').select(['id', 'email', 'name', 'status', 'is_instance_admin', 'can_create_tokens', 'kind', 'service_locked']).where('id', '=', userId).executeTakeFirst();
  if (!u) throw new NotFound('user');
  const service = u.kind === 'service';
  // For a service account the token switch means "its entity admins may mint tokens" (not locked).
  return { id: u.id, email: u.email, name: u.name, status: u.status, isInstanceAdmin: Number(u.is_instance_admin) === 1, isService: service,
    canCreateTokens: service ? Number(u.service_locked) !== 1 : Number(u.can_create_tokens) === 1 };
}

/**
 * Id of the user with this email (case-insensitive), or null. A password account whose email isn't verified and that has
 * no SSO login counts as unknown: anyone holding an invite link could have created it, so "add by email" must not
 * hand it access (callers then make an invite, which goes to the real address).
 */
export async function findUserIdByEmail(ctx: Ctx, email: string): Promise<string | null> {
  const u = await ctx.db.selectFrom('users').select(['id', 'email_verified_at']).where('email', '=', email.trim().toLowerCase()).executeTakeFirst();
  if (!u) return null;
  if (u.email_verified_at) return u.id;
  const [pw, idn] = await Promise.all([
    ctx.db.selectFrom('password_credentials').select('user_id').where('user_id', '=', u.id).executeTakeFirst(),
    ctx.db.selectFrom('identities').select('id').where('user_id', '=', u.id).executeTakeFirst(),
  ]);
  return pw && !idn ? null : u.id;
}
