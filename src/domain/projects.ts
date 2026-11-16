import crypto from 'node:crypto';
import { isEntityMember, isInstanceAdmin, requireEntityCreator } from './access';
import { recordAudit } from './audit';
import type { Actor, Ctx } from './ctx';
import { InvalidInput } from './errors';
import { slugify, uniqueSlug } from './slug';

export type Project = { id: string; entity_id: string; slug: string; name: string; created_by: string; created_at: string };

export async function createProject(ctx: Ctx, actor: Actor, input: { entityId: string; name: string; slug?: string }): Promise<Project> {
  await requireEntityCreator(ctx, actor, input.entityId);
  const name = input.name.trim();
  if (!name) throw new InvalidInput('name required', 'name');
  const slug = await uniqueSlug(slugify(input.slug ?? name), async (s) =>
    !!(await ctx.db.selectFrom('projects').select('id').where('entity_id', '=', input.entityId).where('slug', '=', s).executeTakeFirst()));
  const now = new Date().toISOString();
  const project: Project = { id: crypto.randomUUID(), entity_id: input.entityId, slug, name, created_by: actor.userId, created_at: now };
  await ctx.db.transaction().execute(async (trx) => {
    await trx.insertInto('projects').values(project).execute();
    await trx.insertInto('share_members').values({ target_type: 'project', target_id: project.id, user_id: actor.userId, role: 'owner', source: 'direct', created_at: now }).execute();
    await recordAudit(ctx, { actor, action: 'project.created', targetType: 'project', targetId: project.id, entityId: input.entityId }, trx);
  });
  return project;
}

/** Find a project by entity+slug; optionally create it (caller becomes owner). */
export async function resolveProject(ctx: Ctx, actor: Actor, input: { entityId: string; projectSlug: string; createIfMissing: boolean }): Promise<Project> {
  const p = await ctx.db.selectFrom('projects').selectAll().where('entity_id', '=', input.entityId).where('slug', '=', input.projectSlug).executeTakeFirst();
  if (p) return p;
  if (!input.createIfMissing) throw new InvalidInput(`project "${input.projectSlug}" not found`, 'project');
  return createProject(ctx, actor, { entityId: input.entityId, name: input.projectSlug, slug: input.projectSlug });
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
