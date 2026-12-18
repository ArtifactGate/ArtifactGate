import { lockRow } from '@/db/lock';
import { isUniqueViolation } from '@/db/errors';
import crypto from 'node:crypto';
import type { Transaction } from 'kysely';
import type { DB } from '@/db/types';
import { isEntityMember, isInstanceAdmin } from './access';
import { recordAudit } from './audit';
import { isSystem, type Actor, type AnyActor, type Ctx } from './ctx';
import { Conflict, Forbidden, InvalidInput, NotFound } from './errors';

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const NAME_MAX = 100;
function checkEntityName(name: string): void {
  if (!name.trim()) throw new InvalidInput('name required', 'name');
  if (name.trim().length > NAME_MAX) throw new InvalidInput(`name must be at most ${NAME_MAX} characters`, 'name');
}

/**
 * Creates an entity; with `adminUserId`, its first admin is added in the same transaction (never an admin-less
 * entity). Pass `trx` to run inside the caller's transaction (e.g. the CLI creating the admin user too); with `trx`
 * the actor must be SYSTEM: the admin check for anyone else reads outside it (would wait on SQLite's single writer).
 */
export async function createEntity(
  ctx: Ctx, actor: AnyActor, input: { slug: string; name: string; adminUserId?: string }, trx?: Transaction<DB>,
): Promise<{ id: string }> {
  if (trx && !isSystem(actor)) throw new Error('createEntity: trx is for SYSTEM callers only');
  if (!isSystem(actor) && (actor.tokenId || !(await isInstanceAdmin(ctx, actor.userId)))) {
    throw new Forbidden('only instance admins can create entities');
  }
  if (!SLUG.test(input.slug)) throw new InvalidInput('slug must be lowercase letters, digits, dashes', 'slug');
  checkEntityName(input.name);
  const id = crypto.randomUUID();
  const work = async (t: Transaction<DB>) => {
    const exists = await t.selectFrom('entities').select('id').where('slug', '=', input.slug).executeTakeFirst();
    if (exists) throw new Conflict(`entity "${input.slug}" already exists`);
    const now = new Date().toISOString();
    await t.insertInto('entities').values({
      id, slug: input.slug, name: input.name.trim(), allow_external_sharing: 1,
      created_by: isSystem(actor) ? null : actor.userId, created_at: now,
    }).execute();
    await recordAudit(ctx, { actor, action: 'entity.created', targetType: 'entity', targetId: id, entityId: id }, t);
    if (input.adminUserId) {
      await t.insertInto('entity_members').values({ entity_id: id, user_id: input.adminUserId, role: 'admin', source: 'direct', created_at: now }).execute();
      await recordAudit(ctx, { actor, action: 'entity.member_set', targetType: 'user', targetId: input.adminUserId, entityId: id, metadata: { role: 'admin' } }, t);
    }
  };
  try {
    await (trx ? work(trx) : ctx.db.transaction().execute(work));
  } catch (e) {
    if (isUniqueViolation(e)) throw new Conflict(`entity "${input.slug}" already exists`); // concurrent create won
    throw e;
  }
  return { id };
}

export async function addEntityMember(ctx: Ctx, actor: AnyActor, entityId: string, userId: string, role: 'admin' | 'member'): Promise<void> {
  if (!isSystem(actor)) {
    const ok = !actor.tokenId && ((await isInstanceAdmin(ctx, actor.userId)) || (await isEntityMember(ctx, actor.userId, entityId)) === 'admin');
    if (!ok) throw new Forbidden('only entity or instance admins can add members');
  }
  // A service account acts through tokens only: admin rights would go to whoever holds a token, never to a person.
  if (role === 'admin' && (await ctx.db.selectFrom('users').select('kind').where('id', '=', userId).executeTakeFirst())?.kind === 'service') {
    throw new InvalidInput('service accounts can\'t be entity admins');
  }
  await ctx.db.transaction().execute(async (trx) => {
    if (role === 'member') await assertNotLastAdmin(trx, entityId, userId, 'cannot demote the last entity admin');
    await trx.insertInto('entity_members')
      .values({ entity_id: entityId, user_id: userId, role, source: 'direct', created_at: new Date().toISOString() })
      .onConflict((oc) => oc.columns(['entity_id', 'user_id']).doUpdateSet({ role, source: 'direct' }))
      .execute();
    await recordAudit(ctx, { actor, action: 'entity.member_set', targetType: 'user', targetId: userId, entityId, metadata: { role } }, trx);
  });
}

/** Conflict if `userId` is currently an admin of the entity and the only one. */
async function assertNotLastAdmin(trx: Transaction<DB>, entityId: string, userId: string, message: string): Promise<void> {
  await lockRow(trx, 'entities', entityId); // concurrent demotions of the last two admins queue here
  const cur = await trx.selectFrom('entity_members').select('role').where('entity_id', '=', entityId).where('user_id', '=', userId).executeTakeFirst();
  if (cur?.role !== 'admin') return;
  const n = Number((await trx.selectFrom('entity_members').select((eb) => eb.fn.countAll().as('n'))
    .where('entity_id', '=', entityId).where('role', '=', 'admin').executeTakeFirstOrThrow()).n);
  if (n <= 1) throw new Conflict(message);
}

/**
 * Resolve an entity slug for an actor: visible if instance admin, entity member, or holder of any share inside it.
 * role: the actor's entity role ('guest' = only has shares inside it; instance admins who aren't members count as 'admin').
 */
export async function resolveEntity(ctx: Ctx, actor: Actor, slug: string): Promise<{
  id: string; slug: string; name: string; allowExternalSharing: boolean; allowPublicLinks: boolean; watermark: boolean; role: 'admin' | 'member' | 'guest';
}> {
  const row = await ctx.db.selectFrom('entities').select(['id', 'slug', 'name', 'allow_external_sharing', 'allow_public_links', 'watermark']).where('slug', '=', slug).executeTakeFirst();
  if (!row) throw new NotFound('entity');
  if (actor.tokenEntityId && actor.tokenEntityId !== row.id) throw new NotFound('entity');
  const e = { id: row.id, slug: row.slug, name: row.name, allowExternalSharing: Number(row.allow_external_sharing) === 1, allowPublicLinks: Number(row.allow_public_links) === 1, watermark: Number(row.watermark) === 1 };
  const m = await isEntityMember(ctx, actor.userId, e.id);
  if (m) return { ...e, role: m };
  if (await isInstanceAdmin(ctx, actor.userId)) return { ...e, role: 'admin' };
  const share = await ctx.db.selectFrom('share_members as s')
    .leftJoin('projects as p', (j) => j.onRef('p.id', '=', 's.target_id').on('s.target_type', '=', 'project'))
    .leftJoin('folders as f', (j) => j.onRef('f.id', '=', 's.target_id').on('s.target_type', '=', 'folder'))
    .leftJoin('artifacts as a', (j) => j.onRef('a.id', '=', 's.target_id').on('s.target_type', '=', 'artifact'))
    .select('s.user_id')
    .where('s.user_id', '=', actor.userId)
    .where((eb) => eb.or([eb('p.entity_id', '=', e.id), eb('f.entity_id', '=', e.id), eb('a.entity_id', '=', e.id)]))
    .executeTakeFirst();
  if (!share) throw new NotFound('entity');
  return { ...e, role: 'guest' };
}

/** Entities the actor belongs to or has anything shared from. */
export async function listEntities(ctx: Ctx, actor: Actor): Promise<{ id: string; slug: string; name: string; role: 'admin' | 'member' | 'guest' }[]> {
  const all = await isInstanceAdmin(ctx, actor.userId);
  let q = ctx.db.selectFrom('entities as e')
    .leftJoin('entity_members as em', (j) => j.onRef('em.entity_id', '=', 'e.id').on('em.user_id', '=', actor.userId))
    .select(['e.id', 'e.slug', 'e.name', 'em.role']);
  if (actor.tokenEntityId) q = q.where('e.id', '=', actor.tokenEntityId);
  if (!all) {
    q = q.where((eb) => eb.or([
      eb('em.user_id', 'is not', null),
      eb.exists(eb.selectFrom('share_members as s')
        .leftJoin('projects as p', (j) => j.onRef('p.id', '=', 's.target_id').on('s.target_type', '=', 'project'))
        .leftJoin('folders as f', (j) => j.onRef('f.id', '=', 's.target_id').on('s.target_type', '=', 'folder'))
        .leftJoin('artifacts as a', (j) => j.onRef('a.id', '=', 's.target_id').on('s.target_type', '=', 'artifact'))
        .select('s.user_id').where('s.user_id', '=', actor.userId)
        .where((e2) => e2.or([e2('p.entity_id', '=', e2.ref('e.id')), e2('f.entity_id', '=', e2.ref('e.id')), e2('a.entity_id', '=', e2.ref('e.id'))]))),
    ]));
  }
  const rows = await q.orderBy('e.slug').execute();
  return rows.map((r) => ({ id: r.id, slug: r.slug, name: r.name, role: r.role ?? (all ? 'admin' : 'guest') }));
}

/** Entities the user really belongs to or has shares in (instance admin powers ignored). */
export async function ownEntities(ctx: Ctx, actor: Actor) {
  const all = await listEntities(ctx, actor);
  if (!(await isInstanceAdmin(ctx, actor.userId))) return all;
  const ids = new Set([
    ...(await ctx.db.selectFrom('entity_members').select('entity_id as id').where('user_id', '=', actor.userId).execute()).map((r) => r.id),
    ...(await ctx.db.selectFrom('share_members as s').leftJoin('projects as p', (j) => j.onRef('p.id', '=', 's.target_id').on('s.target_type', '=', 'project'))
      .leftJoin('folders as f', (j) => j.onRef('f.id', '=', 's.target_id').on('s.target_type', '=', 'folder'))
      .leftJoin('artifacts as a', (j) => j.onRef('a.id', '=', 's.target_id').on('s.target_type', '=', 'artifact'))
      .select(['p.entity_id as pe', 'f.entity_id as fe', 'a.entity_id as ae']).where('s.user_id', '=', actor.userId).execute()).flatMap((r) => [r.pe, r.fe, r.ae]),
  ]);
  return all.filter((e) => ids.has(e.id));
}

/** Instance or entity admin only. Non-members get NotFound; tokens are refused. */
export async function requireEntityAdmin(ctx: Ctx, actor: Actor, entityId: string): Promise<void> {
  if (actor.tokenId) throw new Forbidden('API tokens cannot manage entity members');
  const e = await ctx.db.selectFrom('entities').select('id').where('id', '=', entityId).executeTakeFirst();
  if (!e) throw new NotFound('entity');
  if (await isInstanceAdmin(ctx, actor.userId)) return;
  const m = await isEntityMember(ctx, actor.userId, entityId);
  if (!m) throw new NotFound('entity');
  if (m !== 'admin') throw new Forbidden('only entity admins can do this');
}

export async function listEntityMembers(ctx: Ctx, actor: Actor, entityId: string) {
  await requireEntityAdmin(ctx, actor, entityId);
  const rows = await ctx.db.selectFrom('entity_members as m').innerJoin('users as u', 'u.id', 'm.user_id')
    .select(['m.user_id', 'u.email', 'u.name', 'm.role', 'm.source']).where('m.entity_id', '=', entityId).orderBy('u.email').execute();
  return rows.map((r) => ({ userId: r.user_id, email: r.email, name: r.name, role: r.role, source: r.source }));
}

export async function removeEntityMember(ctx: Ctx, actor: Actor, entityId: string, userId: string): Promise<void> {
  await requireEntityAdmin(ctx, actor, entityId);
  await ctx.db.transaction().execute(async (trx) => {
    const cur = await trx.selectFrom('entity_members').select(['role', 'source']).where('entity_id', '=', entityId).where('user_id', '=', userId).executeTakeFirst();
    if (!cur) throw new NotFound('member');
    await refuseManagedRemoval(trx, cur.source);
    await assertNotLastAdmin(trx, entityId, userId, 'cannot remove the last entity admin');
    await trx.deleteFrom('entity_members').where('entity_id', '=', entityId).where('user_id', '=', userId).execute();
    await recordAudit(ctx, { actor, action: 'entity.member_removed', targetType: 'user', targetId: userId, entityId }, trx);
    await downgradeOwnerShares(ctx, trx, actor, entityId, userId);
  });
}

/**
 * Access that comes from a Google group or a linked domain would come back at the next sync / sign-in, so removing it
 * by hand is refused with what to do instead. (Changing such a member's role makes it direct, which then sticks.)
 */
export async function refuseManagedRemoval(trx: Transaction<DB>, source: string): Promise<void> {
  if (source === 'domain') throw new InvalidInput('They joined through a linked domain. Unlink the domain, or deactivate the user.');
  if (source === 'service') throw new InvalidInput('This is a service account: deactivate it under Service accounts instead.');
  if (!source.startsWith('group:')) return;
  const g = await trx.selectFrom('group_grants').select('group_email').where('id', '=', source.slice('group:'.length)).executeTakeFirst();
  throw new InvalidInput(`They have access through the Google group ${g?.group_email ?? '(removed)'}. Remove them from that group in Google, or remove the group here.`);
}

/** A non-member can't stay owner of the entity's projects / folders / loose artifacts (external collaborators can't be owner): owner → editor. */
export async function downgradeOwnerShares(ctx: Ctx, trx: Transaction<DB>, actor: AnyActor, entityId: string, userId: string): Promise<void> {
  const r = await trx.updateTable('share_members').set({ role: 'editor' })
    .where('user_id', '=', userId).where('role', '=', 'owner')
    .where((eb) => eb.or([
      eb.and([eb('target_type', '=', 'project'), eb('target_id', 'in', eb.selectFrom('projects').select('id').where('entity_id', '=', entityId))]),
      eb.and([eb('target_type', '=', 'folder'), eb('target_id', 'in', eb.selectFrom('folders').select('id').where('entity_id', '=', entityId))]),
      eb.and([eb('target_type', '=', 'artifact'), eb('target_id', 'in', eb.selectFrom('artifacts').select('id').where('entity_id', '=', entityId))]),
    ]))
    .executeTakeFirst();
  const n = Number(r.numUpdatedRows);
  if (n) await recordAudit(ctx, { actor, action: 'share.owner_downgraded', targetType: 'user', targetId: userId, entityId, metadata: { count: n, role: 'editor' } }, trx);
}

export async function updateEntitySettings(
  ctx: Ctx, actor: Actor, entityId: string, input: { name?: string; allowExternalSharing?: boolean; watermark?: boolean },
): Promise<void> {
  await requireEntityAdmin(ctx, actor, entityId);
  const set: { name?: string; allow_external_sharing?: 0 | 1; watermark?: 0 | 1 } = {};
  if (input.name !== undefined) {
    const cur = await ctx.db.selectFrom('entities').select('name').where('id', '=', entityId).executeTakeFirst();
    if (input.name.trim() !== cur?.name) checkEntityName(input.name); // an older, longer name can stay while other settings change
    set.name = input.name.trim();
  }
  if (input.allowExternalSharing !== undefined) set.allow_external_sharing = input.allowExternalSharing ? 1 : 0;
  if (input.watermark !== undefined) set.watermark = input.watermark ? 1 : 0;
  if (!Object.keys(set).length) return;
  await ctx.db.transaction().execute(async (trx) => {
    await trx.updateTable('entities').set(set).where('id', '=', entityId).execute();
    await recordAudit(ctx, { actor, action: 'entity.updated', targetType: 'entity', targetId: entityId, entityId, metadata: input }, trx);
  });
}
