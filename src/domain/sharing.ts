import { lockRow } from '@/db/lock';
import { refuseManagedRemoval } from './entities';
import type { Transaction } from 'kysely';
import type { DB } from '@/db/types';
import { entityOfTarget, requireRole, type Role, type Target } from './access';
import { recordAudit } from './audit';
import type { Actor, Ctx } from './ctx';
import { Conflict, Forbidden, InvalidInput, NotFound } from './errors';
import { assertGrantAllowed, isInsider } from './invites';

const ROLES: readonly string[] = ['viewer', 'commenter', 'editor', 'owner'];

/**
 * Checks the actor's role on a project, folder or artifact. Returns the owning entity id and whether the target needs
 * an owner of its own: projects and loose artifacts do; folders and artifacts in a project are always owned by the
 * project's owners.
 */
async function authorize(ctx: Ctx, actor: Actor, t: Target, min: Role, mutate: boolean): Promise<{ entityId: string; needsOwner: boolean }> {
  if (mutate && actor.tokenId) throw new Forbidden('API tokens cannot change sharing');
  await requireRole(ctx, actor, t, min);
  if (t.type === 'project') return { entityId: (await entityOfTarget(ctx.db, t))!, needsOwner: true };
  if (t.type === 'folder') return { entityId: (await entityOfTarget(ctx.db, t))!, needsOwner: false };
  const a = await ctx.db.selectFrom('artifacts').select(['entity_id', 'project_id']).where('id', '=', t.id).executeTakeFirstOrThrow();
  return { entityId: a.entity_id, needsOwner: !a.project_id };
}

const owners = async (trx: Transaction<DB>, t: Target) =>
  Number((await trx.selectFrom('share_members').select((eb) => eb.fn.countAll().as('n'))
    .where('target_type', '=', t.type).where('target_id', '=', t.id).where('role', '=', 'owner').executeTakeFirstOrThrow()).n);

export async function listShareMembers(ctx: Ctx, actor: Actor, target: Target) {
  const { entityId } = await authorize(ctx, actor, target, 'viewer', false);
  const rows = await ctx.db.selectFrom('share_members as s')
    .innerJoin('users as u', 'u.id', 's.user_id')
    .leftJoin('entity_members as em', (j) => j.onRef('em.user_id', '=', 's.user_id').on('em.entity_id', '=', entityId))
    .select(['s.user_id', 'u.email', 'u.name', 's.role', 's.source', 'em.user_id as member', 'u.is_instance_admin', 'u.status'])
    .where('s.target_type', '=', target.type).where('s.target_id', '=', target.id).orderBy('u.email').execute();
  return rows.map((r) => ({ userId: r.user_id, email: r.email, name: r.name, role: r.role, source: r.source, external: r.member === null && !(Number(r.is_instance_admin) === 1 && r.status === 'active') })); // same rule as isInsider
}

const tableOf = (t: Target): 'projects' | 'folders' | 'artifacts' => (t.type === 'project' ? 'projects' : t.type === 'folder' ? 'folders' : 'artifacts');

/** `onlyExisting`: a role change for someone already on the list; NotFound('member') instead of adding them. */
export async function setShareMember(ctx: Ctx, actor: Actor, target: Target, userId: string, role: string, opts: { onlyExisting?: boolean } = {}): Promise<void> {
  if (!ROLES.includes(role)) throw new InvalidInput(`role must be one of ${ROLES.join(', ')}`, 'role');
  const { entityId, needsOwner } = await authorize(ctx, actor, target, 'owner', true);
  const user = await ctx.db.selectFrom('users').select('id').where('id', '=', userId).executeTakeFirst();
  if (!user) throw new NotFound('user');
  await assertGrantAllowed(ctx, ctx.db, { entityId, userIsEntityMember: await isInsider(ctx.db, userId, entityId), role });
  await ctx.db.transaction().execute(async (trx) => {
    if (needsOwner) await lockRow(trx, tableOf(target), target.id); // last-owner check below is read-then-write
    const cur = await trx.selectFrom('share_members').select('role')
      .where('target_type', '=', target.type).where('target_id', '=', target.id).where('user_id', '=', userId).executeTakeFirst();
    if (opts.onlyExisting && !cur) throw new NotFound('member');
    if (needsOwner && cur?.role === 'owner' && role !== 'owner' && (await owners(trx, target)) <= 1) {
      throw new Conflict('cannot demote the last owner; add another owner first');
    }
    await trx.insertInto('share_members')
      .values({ target_type: target.type, target_id: target.id, user_id: userId, role: role as Role, source: 'direct', created_at: new Date().toISOString() })
      .onConflict((oc) => oc.columns(['target_type', 'target_id', 'user_id']).doUpdateSet({ role: role as Role, source: 'direct' }))
      .execute();
    await recordAudit(ctx, { actor, action: 'share.set', targetType: target.type, targetId: target.id, entityId, metadata: { userId, role } }, trx);
  });
}

export async function removeShareMember(ctx: Ctx, actor: Actor, target: Target, userId: string): Promise<void> {
  const { entityId, needsOwner } = await authorize(ctx, actor, target, 'owner', true);
  await ctx.db.transaction().execute(async (trx) => {
    if (needsOwner) await lockRow(trx, tableOf(target), target.id);
    const cur = await trx.selectFrom('share_members').select(['role', 'source'])
      .where('target_type', '=', target.type).where('target_id', '=', target.id).where('user_id', '=', userId).executeTakeFirst();
    if (!cur) throw new NotFound('member');
    await refuseManagedRemoval(trx, cur.source);
    if (needsOwner && cur.role === 'owner' && (await owners(trx, target)) <= 1) throw new Conflict('cannot remove the last owner; add another owner first');
    await trx.deleteFrom('share_members')
      .where('target_type', '=', target.type).where('target_id', '=', target.id).where('user_id', '=', userId).execute();
    await recordAudit(ctx, { actor, action: 'share.removed', targetType: target.type, targetId: target.id, entityId, metadata: { userId } }, trx);
  });
}
