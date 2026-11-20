import type { Transaction } from 'kysely';
import type { DB } from '@/db/types';
import { lockRow } from '@/db/lock';
import crypto from 'node:crypto';
import { sql } from 'kysely';
import { effectiveRole, isEntityMember, isInstanceAdmin, requireEntityCreator, requireRole, type Role } from './access';
import { recordAudit } from './audit';
import type { Actor, Ctx } from './ctx';
import { Conflict, InvalidInput, NotFound } from './errors';
import { slugify, uniqueSlug } from './slug';
import { retryOnUnique } from '@/db/errors';

export type Project = { id: string; entity_id: string; slug: string; name: string; created_by: string; created_at: string; archived_at: string | null };

export async function createProject(ctx: Ctx, actor: Actor, input: { entityId: string; name: string; slug?: string; exactSlug?: boolean }): Promise<Project> {
  await requireEntityCreator(ctx, actor, input.entityId);
  const name = input.name.trim();
  if (!name) throw new InvalidInput('name required', 'name');
  const base = slugify(input.slug ?? name);
  const attempt = (): Promise<Project> => ctx.db.transaction().execute(async (trx) => {
    // Inside the transaction: SQLite serializes it with the insert; on Postgres a lost race is a unique violation (retried).
    const slug = input.exactSlug ? base : await uniqueSlug(base, async (s) =>
      !!(await trx.selectFrom('projects').select('id').where('entity_id', '=', input.entityId).where('slug', '=', s).executeTakeFirst()));
    const now = new Date().toISOString();
    const project: Project = { id: crypto.randomUUID(), entity_id: input.entityId, slug, name, created_by: actor.userId, created_at: now, archived_at: null };
    {
      await trx.insertInto('projects').values(project).execute();
      await trx.insertInto('share_members').values({ target_type: 'project', target_id: project.id, user_id: actor.userId, role: 'owner', source: 'direct', created_at: now }).execute();
      await recordAudit(ctx, { actor, action: 'project.created', targetType: 'project', targetId: project.id, entityId: input.entityId }, trx);
    }
    return project;
  });
  // A concurrent create can take the slug between the lookup and the insert: retry picks the next free one.
  // exactSlug callers (resolveProject) handle that race themselves by reusing the winner, so they get the error.
  const project = input.exactSlug ? await attempt() : await retryOnUnique(attempt);
  return project;
}

/**
 * Find a project by slug (input slugified, so "My Project" and "my-project" are the same project) or, failing that,
 * by its exact display name (case-insensitive; a renamed project keeps its old slug).
 * Missing or not visible to the actor → NotFound (no existence leak). With createIfMissing, a missing
 * project is created with exactly that slug (caller = owner); a concurrent create of the same slug wins and is reused.
 */
export async function resolveProject(ctx: Ctx, actor: Actor, input: { entityId: string; projectSlug: string; createIfMissing: boolean }): Promise<Project> {
  const slug = slugify(input.projectSlug);
  // Slug first; then the display name, which differs from the slug after a rename (agents pass names they read back).
  const find = async () => (await ctx.db.selectFrom('projects').selectAll().where('entity_id', '=', input.entityId).where('slug', '=', slug).executeTakeFirst())
    ?? ctx.db.selectFrom('projects').selectAll().where('entity_id', '=', input.entityId)
      .where(sql<string>`lower(name)`, '=', input.projectSlug.trim().toLowerCase()).orderBy('created_at').executeTakeFirst();
  let p = await find();
  if (!p) {
    if (!input.createIfMissing) throw new NotFound('project');
    try {
      return await createProject(ctx, actor, { entityId: input.entityId, name: input.projectSlug, slug, exactSlug: true });
    } catch (e) {
      p = await find(); // lost a create race → use the winner's project
      if (!p) throw e;
    }
  }
  if (!(await effectiveRole(ctx, actor, { type: 'project', id: p.id }))) throw new NotFound('project');
  return p;
}

/** Projects in an entity the actor can see (instance/entity admins: all; others: shared with them). */
export async function listProjects(ctx: Ctx, actor: Actor, entityId: string): Promise<Project[]> {
  const sees = (await isInstanceAdmin(ctx, actor.userId)) || (await isEntityMember(ctx, actor.userId, entityId)) === 'admin';
  let q = ctx.db.selectFrom('projects as p').selectAll('p').where('p.entity_id', '=', entityId);
  if (actor.tokenEntityId && actor.tokenEntityId !== entityId) return [];
  if (actor.tokenProjectId) q = q.where('p.id', '=', actor.tokenProjectId);
  if (!sees) {
    q = q.where((eb) => eb.exists(eb.selectFrom('share_members as s').select('s.user_id')
      .where('s.target_type', '=', 'project').whereRef('s.target_id', '=', 'p.id').where('s.user_id', '=', actor.userId)));
  }
  return q.orderBy('p.slug').execute();
}

/** One project with its entity, for an actor with at least viewer on it (else NotFound). */
export async function getProject(ctx: Ctx, actor: Actor, projectId: string): Promise<Project & { entity_slug: string; entity_name: string; role: Role }> {
  const role = await requireRole(ctx, actor, { type: 'project', id: projectId }, 'viewer');
  const p = await ctx.db.selectFrom('projects as p').innerJoin('entities as e', 'e.id', 'p.entity_id')
    .selectAll('p').select(['e.slug as entity_slug', 'e.name as entity_name']).where('p.id', '=', projectId).executeTakeFirstOrThrow();
  return { ...p, role };
}

/** Owners change a project's display name; the slug (and so every link) stays. */
export async function renameProject(ctx: Ctx, actor: Actor, input: { projectId: string; name: string }): Promise<void> {
  await requireRole(ctx, actor, { type: 'project', id: input.projectId }, 'owner');
  const name = input.name.trim();
  if (!name) throw new InvalidInput('name required', 'name');
  const p = await ctx.db.selectFrom('projects').select(['entity_id', 'name']).where('id', '=', input.projectId).executeTakeFirstOrThrow();
  if (p.name === name) return;
  await ctx.db.transaction().execute(async (trx) => {
    await trx.updateTable('projects').set({ name }).where('id', '=', input.projectId).execute();
    await recordAudit(ctx, { actor, action: 'project.renamed', targetType: 'project', targetId: input.projectId, entityId: p.entity_id, metadata: { from: p.name, to: name } }, trx);
  });
}

/** Archive (hidden from the entity list, no new work) or unarchive a project. Owners only; a no-op when already in that state. */
export async function setProjectArchived(ctx: Ctx, actor: Actor, input: { projectId: string; archived: boolean }): Promise<void> {
  await requireRole(ctx, actor, { type: 'project', id: input.projectId }, 'owner');
  await ctx.db.transaction().execute(async (trx) => {
    await lockRow(trx, 'projects', input.projectId); // read and write under the lock: two concurrent archives → one audit row
    const p = await trx.selectFrom('projects').select(['entity_id', 'archived_at']).where('id', '=', input.projectId).executeTakeFirstOrThrow();
    if (!!p.archived_at === input.archived) return;
    await trx.updateTable('projects').set({ archived_at: input.archived ? new Date().toISOString() : null }).where('id', '=', input.projectId).execute();
    await recordAudit(ctx, { actor, action: input.archived ? 'project.archived' : 'project.unarchived', targetType: 'project', targetId: input.projectId, entityId: p.entity_id }, trx);
  });
}

/**
 * Refuses new work (new artifacts, versions, moves in) for an archived project. Callers have already checked the
 * actor's role on it, so the refusal reveals nothing they can't see. `db` may be a transaction.
 */
export async function assertProjectActive(db: Pick<Ctx['db'], 'selectFrom'>, projectId: string | null): Promise<void> {
  if (!projectId) return;
  const p = await db.selectFrom('projects').select('archived_at').where('id', '=', projectId).executeTakeFirst();
  if (p?.archived_at) throw new Conflict('project is archived');
}

/**
 * The same check inside the writer's transaction, holding the project row (same lock as setProjectArchived): an
 * archive waits for in-flight writes, and writes that start after it see it. No write lands in an archived project.
 */
export async function assertProjectActiveLocked(trx: Transaction<DB>, projectId: string | null): Promise<void> {
  if (!projectId) return;
  await lockRow(trx, 'projects', projectId);
  await assertProjectActive(trx, projectId);
}
