import { Forbidden, NotFound } from './errors';
import type { Actor, Ctx } from './ctx';

export type Role = 'viewer' | 'commenter' | 'editor' | 'owner';
const RANK: Record<Role, number> = { viewer: 1, commenter: 2, editor: 3, owner: 4 };

export const roleAtLeast = (role: Role | null, min: Role) => role !== null && RANK[role] >= RANK[min];

export type Target = { type: 'project' | 'artifact'; id: string };

export async function isEntityMember(ctx: Ctx, userId: string, entityId: string): Promise<'admin' | 'member' | null> {
  const row = await ctx.db.selectFrom('entity_members').select('role')
    .where('entity_id', '=', entityId).where('user_id', '=', userId).executeTakeFirst();
  return row?.role ?? null;
}

/** Where a target lives and which share list governs it. null = target doesn't exist. */
async function locate(ctx: Ctx, t: Target, includeDeleted = false): Promise<{ entityId: string; projectId: string | null; share: Target } | null> {
  if (t.type === 'project') {
    const p = await ctx.db.selectFrom('projects').select('entity_id').where('id', '=', t.id).executeTakeFirst();
    return p ? { entityId: p.entity_id, projectId: t.id, share: t } : null;
  }
  const a = await ctx.db.selectFrom('artifacts').select(['entity_id', 'project_id'])
    .where('id', '=', t.id).$if(!includeDeleted, (q) => q.where('deleted_at', 'is', null)).executeTakeFirst();
  if (!a) return null;
  return {
    entityId: a.entity_id,
    projectId: a.project_id,
    share: a.project_id ? { type: 'project', id: a.project_id } : t, // artifacts in a project use the project's sharing
  };
}

/**
 * The single place access is decided. Order: user active → token narrowing → instance admin →
 * entity admin → share list. Read-scoped tokens cap at viewer.
 */
/** `includeDeleted` is only for restoring soft-deleted artifacts; every other caller treats deleted artifacts as absent. */
export async function effectiveRole(ctx: Ctx, actor: Actor, target: Target, opts: { includeDeleted?: boolean } = {}): Promise<Role | null> {
  const user = await ctx.db.selectFrom('users').select(['status', 'is_instance_admin']).where('id', '=', actor.userId).executeTakeFirst();
  if (!user || user.status !== 'active') return null;
  const loc = await locate(ctx, target, opts.includeDeleted);
  if (!loc) return null;
  if (actor.tokenEntityId && actor.tokenEntityId !== loc.entityId) return null;
  if (actor.tokenProjectId && actor.tokenProjectId !== loc.projectId) return null;

  let role: Role | null = null;
  if (Number(user.is_instance_admin) === 1 || (await isEntityMember(ctx, actor.userId, loc.entityId)) === 'admin') {
    role = 'owner';
  } else {
    const share = await ctx.db.selectFrom('share_members').select('role')
      .where('target_type', '=', loc.share.type).where('target_id', '=', loc.share.id).where('user_id', '=', actor.userId)
      .executeTakeFirst();
    role = share?.role ?? null;
  }
  if (role && actor.tokenScope === 'read') return 'viewer';
  return role;
}

/** Throws NotFound when the actor has no access at all (no existence leak), Forbidden when the role is too low. */
export async function requireRole(ctx: Ctx, actor: Actor, target: Target, min: Role, opts: { includeDeleted?: boolean } = {}): Promise<Role> {
  const role = await effectiveRole(ctx, actor, target, opts);
  if (role === null) throw new NotFound(target.type);
  if (!roleAtLeast(role, min)) throw new Forbidden(`requires ${min} on this ${target.type}`);
  return role;
}

export async function isInstanceAdmin(ctx: Ctx, userId: string): Promise<boolean> {
  const u = await ctx.db.selectFrom('users').select(['is_instance_admin', 'status']).where('id', '=', userId).executeTakeFirst();
  return !!u && u.status === 'active' && Number(u.is_instance_admin) === 1;
}

/**
 * Gate for creating things directly in an entity (projects, loose artifacts): entity members and instance admins only.
 * External collaborators get Forbidden; actors with no relation to the entity get NotFound.
 */
export async function requireEntityCreator(ctx: Ctx, actor: Actor, entityId: string): Promise<void> {
  const exists = await ctx.db.selectFrom('entities').select('id').where('id', '=', entityId).executeTakeFirst();
  const user = await ctx.db.selectFrom('users').select('status').where('id', '=', actor.userId).executeTakeFirst();
  if (!exists || !user || user.status !== 'active') throw new NotFound('entity');
  if (actor.tokenEntityId && actor.tokenEntityId !== entityId) throw new NotFound('entity');
  if (actor.tokenScope === 'read') throw new Forbidden('read-only token');
  if (actor.tokenProjectId) throw new Forbidden('token is limited to one project');
  if ((await isInstanceAdmin(ctx, actor.userId)) || (await isEntityMember(ctx, actor.userId, entityId))) return;
  const anyShare = await ctx.db.selectFrom('share_members as s')
    .leftJoin('projects as p', (j) => j.onRef('p.id', '=', 's.target_id').on('s.target_type', '=', 'project'))
    .leftJoin('artifacts as a', (j) => j.onRef('a.id', '=', 's.target_id').on('s.target_type', '=', 'artifact'))
    .select('s.user_id').where('s.user_id', '=', actor.userId)
    .where((eb) => eb.or([eb('p.entity_id', '=', entityId), eb('a.entity_id', '=', entityId)]))
    .executeTakeFirst();
  if (anyShare) throw new Forbidden('only entity members can create here');
  throw new NotFound('entity');
}
