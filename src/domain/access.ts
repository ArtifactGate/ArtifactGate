import { inChunks } from '@/db/chunks';
import { Forbidden, NotFound } from './errors';
import type { Actor, Ctx } from './ctx';

export type Role = 'viewer' | 'commenter' | 'editor' | 'owner';
const RANK: Record<Role, number> = { viewer: 1, commenter: 2, editor: 3, owner: 4 };

export const roleAtLeast = (role: Role | null, min: Role) => role !== null && RANK[role] >= RANK[min];

export type Target = { type: 'project' | 'folder' | 'artifact'; id: string };

export async function isEntityMember(ctx: Ctx, userId: string, entityId: string): Promise<'admin' | 'member' | null> {
  const row = await ctx.db.selectFrom('entity_members').select('role')
    .where('entity_id', '=', entityId).where('user_id', '=', userId).executeTakeFirst();
  return row?.role ?? null;
}

/** A folder's own id plus its parent's (two levels at most): the folders whose share lists reach into it. */
async function folderChain(ctx: Ctx, folderId: string | null): Promise<string[]> {
  if (!folderId) return [];
  const f = await ctx.db.selectFrom('folders').select('parent_id').where('id', '=', folderId).executeTakeFirst();
  return f?.parent_id ? [f.parent_id, folderId] : [folderId];
}

/**
 * Where a target lives and which share lists govern it, outermost first: project → folder → subfolder → artifact.
 * null = target doesn't exist. Every list in the chain grants access to what is below it (the highest role wins).
 */
async function locate(ctx: Ctx, t: Target, includeDeleted = false): Promise<{ entityId: string; projectId: string | null; shares: Target[] } | null> {
  if (t.type === 'project') {
    const p = await ctx.db.selectFrom('projects').select('entity_id').where('id', '=', t.id).executeTakeFirst();
    return p ? { entityId: p.entity_id, projectId: t.id, shares: [t] } : null;
  }
  if (t.type === 'folder') {
    const f = await ctx.db.selectFrom('folders').select(['entity_id', 'project_id', 'parent_id', 'deleted_at']).where('id', '=', t.id).executeTakeFirst();
    if (!f || (f.deleted_at && !includeDeleted)) return null;
    const folders = f.parent_id ? [f.parent_id, t.id] : [t.id];
    return { entityId: f.entity_id, projectId: f.project_id, shares: [{ type: 'project', id: f.project_id }, ...folders.map((id) => ({ type: 'folder' as const, id }))] };
  }
  const a = await ctx.db.selectFrom('artifacts').select(['entity_id', 'project_id', 'folder_id'])
    .where('id', '=', t.id).$if(!includeDeleted, (q) => q.where('deleted_at', 'is', null)).executeTakeFirst();
  if (!a) return null;
  // A live artifact's folder is live; a deleted one's folder may be deleted with it (its shares still count for restore).
  const folders = await folderChain(ctx, a.folder_id);
  return {
    entityId: a.entity_id,
    projectId: a.project_id,
    // An artifact in a project: the project's share list, its folders', plus its own (the higher role wins).
    shares: a.project_id ? [{ type: 'project', id: a.project_id }, ...folders.map((id) => ({ type: 'folder' as const, id })), t] : [t],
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
 * Batch form of `roleAtLeast(effectiveRole(…), min)` for artifacts (any entities; the caller has already left out
 * deleted ones, or wants them counted): same order of rules, a fixed number of queries instead of several per
 * artifact. Returns the ids where the actor has at least `min`.
 */
export async function artifactsAtLeast(
  ctx: Ctx, actor: Actor, rows: { id: string; entity_id: string; project_id: string | null }[], min: Role,
): Promise<Set<string>> {
  const chains = await artifactFolderChains(ctx, rows.filter((r) => r.project_id).map((r) => r.id));
  return chainsAtLeast(ctx, actor, rows.map((r) => ({
    id: r.id, entityId: r.entity_id, projectId: r.project_id,
    shares: r.project_id
      ? [{ type: 'project' as const, id: r.project_id }, ...(chains.get(r.id) ?? []).map((id) => ({ type: 'folder' as const, id })), { type: 'artifact' as const, id: r.id }]
      : [{ type: 'artifact' as const, id: r.id }],
  })), min);
}

/** Batch `roleAtLeast(effectiveRole(…), min)` for folders (the caller has left out deleted ones). */
export async function foldersAtLeast(
  ctx: Ctx, actor: Actor, rows: { id: string; entity_id: string; project_id: string; parent_id: string | null }[], min: Role,
): Promise<Set<string>> {
  return chainsAtLeast(ctx, actor, rows.map((r) => ({
    id: r.id, entityId: r.entity_id, projectId: r.project_id,
    shares: [{ type: 'project' as const, id: r.project_id }, ...(r.parent_id ? [{ type: 'folder' as const, id: r.parent_id }] : []), { type: 'folder' as const, id: r.id }],
  })), min);
}

/** effectiveRole's rules over many share chains at once (a fixed number of queries); returns the row ids that pass. */
async function chainsAtLeast(ctx: Ctx, actor: Actor, rows: { id: string; entityId: string; projectId: string | null; shares: Target[] }[], min: Role): Promise<Set<string>> {
  const out = new Set<string>();
  if (!rows.length) return out;
  const user = await ctx.db.selectFrom('users').select(['status', 'is_instance_admin']).where('id', '=', actor.userId).executeTakeFirst();
  if (!user || user.status !== 'active') return out;
  if (actor.tokenScope === 'read' && RANK[min] > RANK.viewer) return out; // read tokens cap at viewer
  const inScope = rows.filter((r) => (!actor.tokenEntityId || actor.tokenEntityId === r.entityId) && (!actor.tokenProjectId || actor.tokenProjectId === r.projectId));
  if (Number(user.is_instance_admin) === 1) {
    for (const r of inScope) out.add(r.id);
    return out;
  }
  const adminOf = new Set((await inChunks([...new Set(inScope.map((r) => r.entityId))], (chunk) => ctx.db.selectFrom('entity_members')
    .select('entity_id').where('user_id', '=', actor.userId).where('role', '=', 'admin').where('entity_id', 'in', chunk).execute())).map((r) => r.entity_id));
  const rest = inScope.filter((r) => !adminOf.has(r.entityId));
  const enough = new Set((Object.keys(RANK) as Role[]).filter((r) => RANK[r] >= RANK[min]));
  const granted = new Set<string>();
  for (const type of ['project', 'folder', 'artifact'] as const) {
    const ids = [...new Set(rest.flatMap((r) => r.shares.filter((t) => t.type === type).map((t) => t.id)))];
    const hits = await inChunks(ids, (chunk) => ctx.db.selectFrom('share_members').select(['target_id', 'role'])
      .where('user_id', '=', actor.userId).where('target_type', '=', type).where('target_id', 'in', chunk).execute());
    for (const h of hits) if (enough.has(h.role)) granted.add(`${type}:${h.target_id}`);
  }
  for (const r of inScope) {
    if (adminOf.has(r.entityId) || r.shares.some((t) => granted.has(`${t.type}:${t.id}`))) out.add(r.id);
  }
  return out;
}

/** Artifact id → the folders (parent first) whose share lists reach it; artifacts at a project root are left out. */
async function artifactFolderChains(ctx: Ctx, artifactIds: string[]): Promise<Map<string, string[]>> {
  const rows = await inChunks(artifactIds, (chunk) => ctx.db.selectFrom('artifacts as a').innerJoin('folders as f', 'f.id', 'a.folder_id')
    .select(['a.id', 'a.folder_id', 'f.parent_id']).where('a.id', 'in', chunk).execute());
  return new Map(rows.map((r) => [r.id, r.parent_id ? [r.parent_id, r.folder_id!] : [r.folder_id!]]));
}

/** `effectiveRole(…) === 'owner'` for artifacts of one entity (deleted ones included), batched. */
export async function ownedArtifacts(ctx: Ctx, actor: Actor, entityId: string, rows: { id: string; project_id: string | null }[]): Promise<Set<string>> {
  return artifactsAtLeast(ctx, actor, rows.map((r) => ({ ...r, entity_id: entityId })), 'owner');
}

/**
 * The project id as this actor may see it: null when they can't see the project (access only through an artifact
 * share inside it). Artifact reads pass project_id through this so the project's existence never leaks.
 */
export async function visibleProjectId(ctx: Ctx, actor: Actor, projectId: string | null): Promise<string | null> {
  if (!projectId) return null;
  return (await effectiveRole(ctx, actor, { type: 'project', id: projectId })) ? projectId : null;
}

/**
 * The folder id as this actor may see it: null when they have no role on it. Roles only flow downward, so a visible
 * folder's subfolders are visible too, and an artifact's folder is either visible or the whole folder path is hidden.
 */
export async function visibleFolderId(ctx: Ctx, actor: Actor, folderId: string | null): Promise<string | null> {
  if (!folderId) return null;
  return (await effectiveRole(ctx, actor, { type: 'folder', id: folderId })) ? folderId : null;
}

/**
 * The entity a share target belongs to; undefined when it's gone (or, with `live`, deleted). Unchecked: callers
 * authorize first. `db` may be a transaction.
 */
export async function entityOfTarget(db: Pick<Ctx['db'], 'selectFrom'>, t: Target, opts: { live?: boolean } = {}): Promise<string | undefined> {
  const table = t.type === 'project' ? 'projects' : t.type === 'folder' ? 'folders' : 'artifacts';
  let q = db.selectFrom(table).select('entity_id').where('id', '=', t.id);
  if (opts.live && t.type !== 'project') q = q.where('deleted_at', 'is', null);
  return (await q.executeTakeFirst())?.entity_id;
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
    .leftJoin('folders as f', (j) => j.onRef('f.id', '=', 's.target_id').on('s.target_type', '=', 'folder'))
    .leftJoin('artifacts as a', (j) => j.onRef('a.id', '=', 's.target_id').on('s.target_type', '=', 'artifact'))
    .select('s.user_id').where('s.user_id', '=', actor.userId)
    .where((eb) => eb.or([eb('p.entity_id', '=', entityId), eb('f.entity_id', '=', entityId), eb('a.entity_id', '=', entityId)]))
    .executeTakeFirst();
  if (anyShare) throw new Forbidden('only entity members can create here');
  throw new NotFound('entity');
}
