import crypto from 'node:crypto';
import { sql } from 'kysely';
import type { GrantScope } from '@/db/types';
import { getDirectory } from '@/google/directory';
import { reconcileTarget, syncGrant } from '@/jobs/group-sync';
import { recordAudit } from './audit';
import type { Actor, Ctx } from './ctx';
import { Conflict, InvalidInput, NotFound } from './errors';
import { authorizeTarget } from './invites';

/** Owner decision 2026-11-18: a grant starts at the lowest role; whoever manages it may raise it (never to owner). */
const ROLES: Record<GrantScope, readonly string[]> = {
  entity: ['member', 'admin'],
  project: ['viewer', 'commenter', 'editor'],
  folder: ['viewer', 'commenter', 'editor'],
  artifact: ['viewer', 'commenter', 'editor'],
};

export async function createGroupGrant(ctx: Ctx, actor: Actor, input: { scope: GrantScope; targetId: string; groupEmail: string }): Promise<{ id: string }> {
  if (!Object.hasOwn(ROLES, input.scope)) throw new InvalidInput('scope must be entity, project, folder or artifact', 'scope');
  const entityId = await authorizeTarget(ctx, actor, { scope: input.scope, id: input.targetId }, 'group access');
  const dir = getDirectory(ctx);
  if (!dir) throw new InvalidInput('Google group sync is not configured');
  const group = input.groupEmail.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(group)) throw new InvalidInput('Enter the group’s email address', 'groupEmail');
  const dup = await ctx.db.selectFrom('group_grants').select('id')
    .where('scope', '=', input.scope).where('target_id', '=', input.targetId).where('group_email', '=', group).executeTakeFirst();
  if (dup) throw new Conflict('That group already has access here');
  let exists: boolean;
  try {
    exists = await dir.groupExists(group);
  } catch (e) {
    ctx.log.error({ group: JSON.stringify(group), err: (e as Error).message }, 'group check failed');
    throw new InvalidInput(`Couldn’t check the group with Google: ${(e as Error).message}`, 'groupEmail');
  }
  if (!exists) throw new InvalidInput('No Google group with that address', 'groupEmail');

  const id = crypto.randomUUID();
  const role = ROLES[input.scope][0];
  await ctx.db.transaction().execute(async (trx) => {
    await trx.insertInto('group_grants').values({
      id, scope: input.scope, target_id: input.targetId, entity_id: entityId, group_email: group, role,
      created_by: actor.userId, created_at: new Date().toISOString(), last_synced_at: null, last_error: null,
    }).execute();
    await recordAudit(ctx, { actor, action: 'group_grant.created', targetType: input.scope, targetId: input.targetId, entityId, metadata: { grantId: id, group, role } }, trx);
  });
  await syncGrant(ctx, id); // failures are recorded on the grant and shown in its row
  return { id };
}

async function loadGrant(ctx: Ctx, actor: Actor, id: string) {
  const g = await ctx.db.selectFrom('group_grants').selectAll().where('id', '=', id).executeTakeFirst();
  if (!g) throw new NotFound('group grant');
  await authorizeTarget(ctx, actor, { scope: g.scope, id: g.target_id }, 'group access');
  return g;
}

export async function setGroupGrantRole(ctx: Ctx, actor: Actor, id: string, role: string): Promise<void> {
  const g = await loadGrant(ctx, actor, id);
  if (!ROLES[g.scope].includes(role)) throw new InvalidInput(`role must be one of ${ROLES[g.scope].join(', ')}`, 'role');
  if (g.role === role) return;
  await ctx.db.transaction().execute(async (trx) => {
    await trx.updateTable('group_grants').set({ role }).where('id', '=', id).execute();
    await recordAudit(ctx, { actor, action: 'group_grant.role_changed', targetType: g.scope, targetId: g.target_id, entityId: g.entity_id, metadata: { grantId: id, group: g.group_email, from: g.role, role } }, trx);
    await reconcileTarget(ctx, trx, { scope: g.scope, targetId: g.target_id });
  });
}

export async function deleteGroupGrant(ctx: Ctx, actor: Actor, id: string): Promise<void> {
  const g = await loadGrant(ctx, actor, id);
  await ctx.db.transaction().execute(async (trx) => {
    await trx.deleteFrom('group_grants').where('id', '=', id).execute(); // cascades the member cache
    await recordAudit(ctx, { actor, action: 'group_grant.deleted', targetType: g.scope, targetId: g.target_id, entityId: g.entity_id, metadata: { grantId: id, group: g.group_email } }, trx);
    await reconcileTarget(ctx, trx, { scope: g.scope, targetId: g.target_id });
  });
}

export async function listGroupGrants(ctx: Ctx, actor: Actor, target: { scope: GrantScope; id: string }) {
  await authorizeTarget(ctx, actor, target, 'group access');
  const rows = await ctx.db.selectFrom('group_grants as g')
    .select(['g.id', 'g.group_email', 'g.role', 'g.last_synced_at', 'g.last_error', 'g.created_at'])
    .select((eb) => eb.selectFrom('group_grant_members as m').select(sql<number>`count(*)`.as('n')).whereRef('m.grant_id', '=', 'g.id').where('m.member', '=', 1).as('memberCount'))
    .where('g.scope', '=', target.scope).where('g.target_id', '=', target.id).orderBy('g.group_email').execute();
  return rows.map((r) => ({
    id: r.id, groupEmail: r.group_email, role: r.role, lastSyncedAt: r.last_synced_at, lastError: r.last_error, memberCount: Number(r.memberCount ?? 0),
  }));
}

export const groupGrantRoles = (scope: GrantScope) => ROLES[scope];
