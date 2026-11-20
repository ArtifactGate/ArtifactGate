import { inChunks } from '@/db/chunks';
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

/** Where a target lives and which share lists govern it. null = target doesn't exist. */
async function locate(ctx: Ctx, t: Target, includeDeleted = false): Promise<{ entityId: string; projectId: string | null; shares: Target[] } | null> {
  if (t.type === 'project') {
    const p = await ctx.db.selectFrom('projects').select('entity_id').where('id', '=', t.id).executeTakeFirst();
    return p ? { entityId: p.entity_id, projectId: t.id, shares: [t] } : null;
  }
  const a = await ctx.db.selectFrom('artifacts').select(['entity_id', 'project_id'])
    .where('id', '=', t.id).$if(!includeDeleted, (q) => q.where('deleted_at', 'is', null)).executeTakeFirst();
  if (!a) return null;
  return {
    entityId: a.entity_id,
    projectId: a.project_id,
    // An artifact in a project: the project's share list plus its own (the higher role wins).
    shares: a.project_id ? [{ type: 'project', id: a.project_id }, t] : [t],
  };
}

/**
 * The single place access is decided. Order: user active → token narrowing → instance admin →
 * entity admin → share lists (highest role). Read-scoped tokens cap at viewer.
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
    const rows = await ctx.db.selectFrom('share_members').select('role').where('user_id', '=', actor.userId)
      .where((eb) => eb.or(loc.shares.map((sh) => eb.and([eb('target_type', '=', sh.type), eb('target_id', '=', sh.id)]))))
      .execute();
    for (const r of rows) if (!role || RANK[r.role] > RANK[role]) role = r.role;
  }
  if (role && actor.tokenScope === 'read') return 'viewer';
  return role;
}

/**
 * Batch form of `effectiveRole(…) === 'owner'` for artifacts of one entity (deleted ones included): same order of
 * rules, a fixed number of queries instead of several per artifact. Returns the ids the actor owns.
 */
export async function ownedArtifacts(ctx: Ctx, actor: Actor, entityId: string, rows: { id: string; project_id: string | null }[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (!rows.length) return out;
  const user = await ctx.db.selectFrom('users').select(['status', 'is_instance_admin']).where('id', '=', actor.userId).executeTakeFirst();
  if (!user || user.status !== 'active') return out;
  if (actor.tokenEntityId && actor.tokenEntityId !== entityId) return out;
  if (actor.tokenScope === 'read') return out; // read tokens cap at viewer
  const inScope = rows.filter((r) => !actor.tokenProjectId || actor.tokenProjectId === r.project_id);
  if (Number(user.is_instance_admin) === 1 || (await isEntityMember(ctx, actor.userId, entityId)) === 'admin') {
    for (const r of inScope) out.add(r.id);
    return out;
  }
  const artifactIds = inScope.map((r) => r.id);
  const projectIds = [...new Set(inScope.map((r) => r.project_id).filter((p): p is string => !!p))];
  const owned = async (type: 'artifact' | 'project', ids: string[]) => new Set((await inChunks(ids, (chunk) => ctx.db.selectFrom('share_members')
    .select('target_id').where('user_id', '=', actor.userId).where('role', '=', 'owner')
    .where('target_type', '=', type).where('target_id', 'in', chunk).execute())).map((r) => r.target_id));
  const ownA = await owned('artifact', artifactIds);
  const ownP = await owned('project', projectIds);
  for (const r of inScope) if (ownA.has(r.id) || (r.project_id && ownP.has(r.project_id))) out.add(r.id);
  return out;
}

/**
 * The project id as this actor may see it: null when they can't see the project (access only through an artifact
 * share inside it). Artifact reads pass project_id through this so the project's existence never leaks.
 */
export async function visibleProjectId(ctx: Ctx, actor: Actor, projectId: string | null): Promise<string | null> {
  if (!projectId) return null;
  return (await effectiveRole(ctx, actor, { type: 'project', id: projectId })) ? projectId : null;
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
