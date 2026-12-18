import crypto from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import { lockRow } from '@/db/lock';
import { retryOnUnique } from '@/db/errors';
import type { DB, FoldersTable } from '@/db/types';
import { effectiveRole, foldersAtLeast, requireRole, type Role } from './access';
import { recordAudit } from './audit';
import type { Actor, Ctx } from './ctx';
import { Conflict, InvalidInput, NotFound } from './errors';
import { isInsider } from './invites';
import { assertProjectActive, listProjects } from './projects';
import { slugify, uniqueSlug } from './slug';
import { folderPath } from './locate';

/**
 * Folders organize a project's artifacts, two levels deep (folder → subfolder), and are share targets: a role on a
 * folder reaches its subfolder and every artifact filed in either (roles only add, the highest one wins; see
 * `locate` in access.ts). Someone with a role on a folder but not on its project sees the folder without the project.
 */
export type Folder = Pick<FoldersTable, 'id' | 'entity_id' | 'project_id' | 'parent_id' | 'slug' | 'name' | 'created_by' | 'created_at'>;
/** A folder level the viewer may see (paths are cut at the first level they can see). */
export type FolderCrumb = { id: string; slug: string; name: string };

const FOLDER_COLS = ['id', 'entity_id', 'project_id', 'parent_id', 'slug', 'name', 'created_by', 'created_at'] as const;
const RESTORE_WINDOW_MS = 30 * 24 * 3600_000;

const liveFolder = (db: Pick<Ctx['db'], 'selectFrom'>, id: string) =>
  db.selectFrom('folders').select(FOLDER_COLS).where('id', '=', id).where('deleted_at', 'is', null).executeTakeFirst();

/**
 * Creates a folder at a project's root (`projectId`) or inside a top-level folder (`parentId`). Needs editor on where
 * it goes; the project must be active. The creator owns the new folder when they're inside the entity (outsiders can
 * never be owners).
 */
export async function createFolder(ctx: Ctx, actor: Actor, input: { projectId?: string; parentId?: string; name: string }): Promise<Folder> {
  if (!!input.projectId === !!input.parentId) throw new InvalidInput('give either a project or a parent folder', 'parent');
  const name = input.name.trim();
  if (!name) throw new InvalidInput('name required', 'name');
  if (name.length > 200) throw new InvalidInput('name is too long (200 characters at most)', 'name');
  let projectId: string;
  if (input.parentId) {
    await requireRole(ctx, actor, { type: 'folder', id: input.parentId }, 'editor');
    const parent = (await liveFolder(ctx.db, input.parentId))!;
    if (parent.parent_id) throw new InvalidInput('folders nest at most two levels', 'parent');
    projectId = parent.project_id;
  } else {
    await requireRole(ctx, actor, { type: 'project', id: input.projectId! }, 'editor');
    projectId = input.projectId!;
  }
  await assertProjectActive(ctx.db, projectId);
  const { entity_id: entityId } = await ctx.db.selectFrom('projects').select('entity_id').where('id', '=', projectId).executeTakeFirstOrThrow();
  const owner = await isInsider(ctx.db, actor.userId, entityId);
  const base = slugify(name);
  return retryOnUnique(() => ctx.db.transaction().execute(async (trx) => {
    if (input.parentId) {
      await lockRow(trx, 'folders', input.parentId); // same lock as deleteFolder: no subfolder lands in a folder being deleted
      if (!(await liveFolder(trx, input.parentId))) throw new NotFound('folder');
    }
    const slug = await uniqueSlug(base, async (s) =>
      !!(await trx.selectFrom('folders').select('id').where('entity_id', '=', entityId).where('slug', '=', s).executeTakeFirst()));
    const now = new Date().toISOString();
    const folder: Folder = { id: crypto.randomUUID(), entity_id: entityId, project_id: projectId, parent_id: input.parentId ?? null, slug, name, created_by: actor.userId, created_at: now };
    await trx.insertInto('folders').values({ ...folder, deleted_at: null, deleted_with: null }).execute();
    if (owner) {
      await trx.insertInto('share_members').values({ target_type: 'folder', target_id: folder.id, user_id: actor.userId, role: 'owner', source: 'direct', created_at: now }).execute();
    }
    await recordAudit(ctx, { actor, action: 'folder.created', targetType: 'folder', targetId: folder.id, entityId, metadata: { name, parent: input.parentId ?? null } }, trx);
    return folder;
  }));
}

/**
 * One folder for an actor with at least viewer on it (else NotFound), with what they may see around it: the project
 * (null when hidden) and the folder path from the first visible level down to this folder.
 */
export async function getFolder(ctx: Ctx, actor: Actor, folderId: string): Promise<Folder & {
  role: Role; entity_slug: string; entity_name: string; project: { id: string; slug: string; name: string; archived_at: string | null } | null; path: FolderCrumb[];
}> {
  const role = await requireRole(ctx, actor, { type: 'folder', id: folderId }, 'viewer');
  const f = await ctx.db.selectFrom('folders as f').innerJoin('entities as e', 'e.id', 'f.entity_id')
    .select(FOLDER_COLS.map((c) => `f.${c}` as const)).select(['e.slug as entity_slug', 'e.name as entity_name'])
    .where('f.id', '=', folderId).executeTakeFirstOrThrow();
  const path = await visibleFolderPath(ctx, actor, f.id);
  const project = (await effectiveRole(ctx, actor, { type: 'project', id: f.project_id }))
    ? await ctx.db.selectFrom('projects').select(['id', 'slug', 'name', 'archived_at']).where('id', '=', f.project_id).executeTakeFirstOrThrow()
    : null;
  return { ...f, role, project, path };
}

/**
 * The folder path (outermost first, ending at `folderId`) cut to the levels the actor may see; [] when they see none.
 * Roles flow downward only, so the visible levels are always a tail of the path.
 */
export async function visibleFolderPath(ctx: Ctx, actor: Actor, folderId: string | null): Promise<FolderCrumb[]> {
  if (!folderId) return [];
  const f = await ctx.db.selectFrom('folders').select(['id', 'slug', 'name', 'parent_id']).where('id', '=', folderId).executeTakeFirst();
  if (!f) return [];
  const chain: (FolderCrumb & { parent_id: string | null })[] = [f];
  if (f.parent_id) {
    const p = await ctx.db.selectFrom('folders').select(['id', 'slug', 'name', 'parent_id']).where('id', '=', f.parent_id).executeTakeFirst();
    if (p) chain.unshift(p);
  }
  const out: FolderCrumb[] = [];
  for (const c of chain) {
    if (out.length || (await effectiveRole(ctx, actor, { type: 'folder', id: c.id }))) out.push({ id: c.id, slug: c.slug, name: c.name });
  }
  return out;
}

/** Visible paths for many folders at once (artifact lists): folder id → crumbs, cut like `visibleFolderPath`. */
export async function visibleFolderPaths(ctx: Ctx, actor: Actor, folderIds: (string | null)[]): Promise<Map<string, FolderCrumb[]>> {
  const ids = [...new Set(folderIds.filter((x): x is string => !!x))];
  const out = new Map<string, FolderCrumb[]>();
  if (!ids.length) return out;
  const own = await ctx.db.selectFrom('folders').select(['id', 'entity_id', 'project_id', 'parent_id', 'slug', 'name']).where('id', 'in', ids).execute();
  const parentIds = [...new Set(own.map((f) => f.parent_id).filter((x): x is string => !!x))];
  const parents = parentIds.length
    ? await ctx.db.selectFrom('folders').select(['id', 'entity_id', 'project_id', 'parent_id', 'slug', 'name']).where('id', 'in', parentIds).execute()
    : [];
  const all = [...own, ...parents];
  const seen = await foldersAtLeast(ctx, actor, all, 'viewer');
  const byId = new Map(all.map((f) => [f.id, f]));
  for (const f of own) {
    const chain = f.parent_id && byId.has(f.parent_id) ? [byId.get(f.parent_id)!, f] : [f];
    out.set(f.id, chain.filter((c) => seen.has(c.id)).map(({ id, slug, name }) => ({ id, slug, name })));
  }
  return out;
}

/** Live folders directly inside a project's root (`parentId` null) or a folder, that the actor sees, by name. */
export async function listFolders(ctx: Ctx, actor: Actor, input: { projectId: string; parentId: string | null }): Promise<Folder[]> {
  let q = ctx.db.selectFrom('folders').select(FOLDER_COLS).where('project_id', '=', input.projectId).where('deleted_at', 'is', null);
  q = input.parentId ? q.where('parent_id', '=', input.parentId) : q.where('parent_id', 'is', null);
  const rows = await q.execute();
  const seen = await foldersAtLeast(ctx, actor, rows, 'viewer');
  return rows.filter((r) => seen.has(r.id)).sort(byName);
}

/** Every live folder of a project the actor sees (move pickers, MCP `list_folders`), parents before children. */
export async function listProjectFolders(ctx: Ctx, actor: Actor, projectId: string): Promise<(Folder & { role: Role })[]> {
  const rows = await ctx.db.selectFrom('folders').select(FOLDER_COLS).where('project_id', '=', projectId).where('deleted_at', 'is', null).execute();
  const seen = await foldersAtLeast(ctx, actor, rows, 'viewer');
  const editable = await foldersAtLeast(ctx, actor, rows, 'editor');
  const owned = await foldersAtLeast(ctx, actor, rows, 'owner');
  const visible = rows.filter((r) => seen.has(r.id)).map((r) => ({ ...r, role: (owned.has(r.id) ? 'owner' : editable.has(r.id) ? 'editor' : 'viewer') as Role }));
  const top = visible.filter((r) => !r.parent_id || !seen.has(r.parent_id)).sort(byName);
  return top.flatMap((t) => [t, ...visible.filter((c) => c.parent_id === t.id).sort(byName)]);
}

/**
 * Folders of an entity reached only through a folder share: the actor sees them but neither their project nor (for a
 * subfolder) their parent. Entity browse lists these next to projects, like artifacts shared on their own.
 */
export async function sharedFolders(ctx: Ctx, actor: Actor, entityId: string): Promise<Folder[]> {
  const shared = await ctx.db.selectFrom('share_members as s').innerJoin('folders as f', 'f.id', 's.target_id')
    .select(FOLDER_COLS.map((c) => `f.${c}` as const))
    .where('s.target_type', '=', 'folder').where('s.user_id', '=', actor.userId)
    .where('f.entity_id', '=', entityId).where('f.deleted_at', 'is', null).execute();
  if (!shared.length) return [];
  const seen = await foldersAtLeast(ctx, actor, shared, 'viewer'); // token narrowing, deactivated users
  const projects = new Set((await listProjects(ctx, actor, entityId)).map((p) => p.id));
  const sharedIds = new Set(shared.map((f) => f.id));
  return shared.filter((f) => seen.has(f.id) && !projects.has(f.project_id) && !(f.parent_id && sharedIds.has(f.parent_id))).sort(byName);
}

/** Slug → id for URL routing. NOT access-checked: load through getFolder (same NotFound for missing and hidden). */
export async function folderIdBySlug(ctx: Ctx, entitySlug: string, folderSlug: string): Promise<string> {
  const r = await ctx.db.selectFrom('folders as f').innerJoin('entities as e', 'e.id', 'f.entity_id').select('f.id')
    .where('e.slug', '=', entitySlug).where('f.slug', '=', folderSlug).where('f.deleted_at', 'is', null).executeTakeFirst();
  if (!r) throw new NotFound('folder');
  return r.id;
}

/** Readable path of a folder (null when gone). Call only after the caller has passed an access check on it. */
export async function folderPathById(ctx: Ctx, folderId: string): Promise<string | null> {
  const r = await ctx.db.selectFrom('folders as f').innerJoin('entities as e', 'e.id', 'f.entity_id')
    .select(['f.slug', 'e.slug as entitySlug']).where('f.id', '=', folderId).where('f.deleted_at', 'is', null).executeTakeFirst();
  return r ? folderPath(r.entitySlug, r.slug) : null;
}

/**
 * A folder by path inside a project the actor can see: "reports" or "reports/2026", each level matched by slug, then by
 * display name (case-insensitive). `createIfMissing` creates missing levels (editor on where each goes).
 */
export async function resolveFolderPath(ctx: Ctx, actor: Actor, input: { projectId: string; path: string; createIfMissing: boolean }): Promise<Folder> {
  const parts = input.path.split('/').map((p) => p.trim()).filter(Boolean);
  if (!parts.length) throw new InvalidInput('folder path is empty', 'folder');
  if (parts.length > 2) throw new InvalidInput('folders nest at most two levels', 'folder');
  await requireRole(ctx, actor, { type: 'project', id: input.projectId }, 'viewer');
  let parent: Folder | null = null;
  for (const part of parts) {
    const children = await listFolders(ctx, actor, { projectId: input.projectId, parentId: parent?.id ?? null });
    const slug = slugify(part);
    let hit: Folder | null = children.find((c) => c.slug === slug) ?? children.find((c) => c.name.toLowerCase() === part.toLowerCase()) ?? null;
    if (!hit) {
      if (!input.createIfMissing) throw new NotFound('folder');
      hit = await createFolder(ctx, actor, parent ? { parentId: parent.id, name: part } : { projectId: input.projectId, name: part });
    }
    parent = hit;
  }
  return parent!;
}

/** A folder by its entity-unique slug (or exact name when unambiguous) for actors who see the folder but maybe not its project. */
export async function resolveFolder(ctx: Ctx, actor: Actor, input: { entityId: string; folder: string }): Promise<Folder> {
  const slug = slugify(input.folder);
  const bySlug = await ctx.db.selectFrom('folders').select(FOLDER_COLS).where('entity_id', '=', input.entityId).where('slug', '=', slug).where('deleted_at', 'is', null).executeTakeFirst();
  const candidates = bySlug ? [bySlug] : await ctx.db.selectFrom('folders').select(FOLDER_COLS).where('entity_id', '=', input.entityId)
    .where(sql<string>`lower(name)`, '=', input.folder.trim().toLowerCase()).where('deleted_at', 'is', null).execute();
  const seen = await foldersAtLeast(ctx, actor, candidates, 'viewer');
  const visible = candidates.filter((c) => seen.has(c.id));
  if (!visible.length) throw new NotFound('folder');
  if (visible.length > 1) throw new InvalidInput(`several folders are named "${input.folder.trim()}": use the slug (${visible.map((v) => v.slug).join(', ')})`, 'folder');
  return visible[0];
}

/** Editors change a folder's display name; the slug (and so every link) stays. */
export async function renameFolder(ctx: Ctx, actor: Actor, input: { folderId: string; name: string }): Promise<void> {
  await requireRole(ctx, actor, { type: 'folder', id: input.folderId }, 'editor');
  const name = input.name.trim();
  if (!name) throw new InvalidInput('name required', 'name');
  if (name.length > 200) throw new InvalidInput('name is too long (200 characters at most)', 'name');
  const f = (await liveFolder(ctx.db, input.folderId))!;
  if (f.name === name) return;
  await ctx.db.transaction().execute(async (trx) => {
    await trx.updateTable('folders').set({ name }).where('id', '=', input.folderId).execute();
    await recordAudit(ctx, { actor, action: 'folder.renamed', targetType: 'folder', targetId: input.folderId, entityId: f.entity_id, metadata: { from: f.name, to: name } }, trx);
  });
}

/**
 * Deletes a folder with everything in it (owner on the folder): the folder, its subfolders and their live artifacts
 * are soft-deleted as one batch (`deleted_with` = this folder). `restoreFolder` brings that batch back within 30 days;
 * GC purges it after.
 */
export async function deleteFolder(ctx: Ctx, actor: Actor, folderId: string): Promise<{ artifacts: number; folders: number }> {
  await requireRole(ctx, actor, { type: 'folder', id: folderId }, 'owner');
  return ctx.db.transaction().execute(async (trx) => {
    await lockRow(trx, 'folders', folderId); // creates/moves/publishes into it wait, then see it deleted
    const f = await liveFolder(trx, folderId);
    if (!f) return { artifacts: 0, folders: 0 };
    const subs = (await trx.selectFrom('folders').select('id').where('parent_id', '=', folderId).where('deleted_at', 'is', null).orderBy('id').execute()).map((r) => r.id);
    for (const id of subs) await lockRow(trx, 'folders', id); // parent before child, the order everyone takes
    const now = new Date().toISOString();
    await trx.updateTable('folders').set({ deleted_at: now, deleted_with: folderId }).where('id', 'in', [folderId, ...subs]).execute();
    const arts = await trx.updateTable('artifacts').set({ deleted_at: now, deleted_with: folderId })
      .where('folder_id', 'in', [folderId, ...subs]).where('deleted_at', 'is', null).executeTakeFirst();
    const result = { artifacts: Number(arts.numUpdatedRows), folders: subs.length + 1 };
    await recordAudit(ctx, { actor, action: 'folder.deleted', targetType: 'folder', targetId: folderId, entityId: f.entity_id, metadata: { name: f.name, ...result } }, trx);
    return result;
  });
}

/** Brings back a deleted folder with everything its delete took (owner, within 30 days, its parent must be live). */
export async function restoreFolder(ctx: Ctx, actor: Actor, folderId: string): Promise<void> {
  const f = await ctx.db.selectFrom('folders').select(['entity_id', 'parent_id', 'deleted_at', 'deleted_with']).where('id', '=', folderId).executeTakeFirst();
  if (!f?.deleted_at || Date.now() - Date.parse(f.deleted_at) > RESTORE_WINDOW_MS) throw new NotFound('folder');
  await requireRole(ctx, actor, { type: 'folder', id: folderId }, 'owner', { includeDeleted: true });
  if (f.deleted_with !== folderId) throw new Conflict('this folder was deleted with its parent folder: restore that one');
  await ctx.db.transaction().execute(async (trx) => {
    if (f.parent_id) {
      await lockRow(trx, 'folders', f.parent_id);
      if (!(await liveFolder(trx, f.parent_id))) throw new Conflict('its parent folder is deleted: restore that one first');
    }
    await lockRow(trx, 'folders', folderId);
    const still = await trx.selectFrom('folders').select('id').where('id', '=', folderId).where('deleted_with', '=', folderId).executeTakeFirst();
    if (!still) return;
    await trx.updateTable('folders').set({ deleted_at: null, deleted_with: null }).where('deleted_with', '=', folderId).execute();
    await trx.updateTable('artifacts').set({ deleted_at: null, deleted_with: null }).where('deleted_with', '=', folderId).execute();
    await recordAudit(ctx, { actor, action: 'folder.restored', targetType: 'folder', targetId: folderId, entityId: f.entity_id }, trx);
  });
}

/** Deleted folders of an entity the actor could restore (owner), still inside the window, with how many artifacts went with each. */
export async function listDeletedFolders(ctx: Ctx, actor: Actor, input: { entityId: string }): Promise<(Folder & { deleted_at: string; artifacts: number })[]> {
  const cutoff = new Date(Date.now() - RESTORE_WINDOW_MS).toISOString();
  const rows = await ctx.db.selectFrom('folders').select([...FOLDER_COLS, 'deleted_at'])
    .where('entity_id', '=', input.entityId).where('deleted_at', '>', cutoff).whereRef('deleted_with', '=', 'id').orderBy('deleted_at', 'desc').execute();
  if (!rows.length) return [];
  const owned = await foldersAtLeast(ctx, actor, rows, 'owner');
  const mine = rows.filter((r) => owned.has(r.id));
  const counts = mine.length ? await ctx.db.selectFrom('artifacts').select(['deleted_with', (eb) => eb.fn.countAll().as('n')])
    .where('deleted_with', 'in', mine.map((r) => r.id)).groupBy('deleted_with').execute() : [];
  const n = new Map(counts.map((c) => [c.deleted_with!, Number(c.n)]));
  return mine.map((r) => ({ ...r, deleted_at: r.deleted_at!, artifacts: n.get(r.id) ?? 0 }));
}

/** Locks a destination folder inside a writer's transaction and refuses a deleted one (deleteFolder takes the same lock). */
export async function assertFolderLiveLocked(trx: Transaction<DB>, folderId: string | null): Promise<void> {
  if (!folderId) return;
  await lockRow(trx, 'folders', folderId);
  if (!(await liveFolder(trx, folderId))) throw new NotFound('folder');
}

/** The live folder an artifact may be published or moved into (editor on it), checked against the target project. */
export async function destinationFolder(ctx: Ctx, actor: Actor, folderId: string, projectId?: string | null): Promise<Folder> {
  await requireRole(ctx, actor, { type: 'folder', id: folderId }, 'editor');
  const f = (await liveFolder(ctx.db, folderId))!;
  if (projectId !== undefined && projectId !== f.project_id) throw new InvalidInput('that folder is in another project', 'folder');
  return f;
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
