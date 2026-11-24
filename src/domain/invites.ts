import crypto from 'node:crypto';
import { sendMail } from '@/auth/mailer';
import type { Kysely, Transaction } from 'kysely';
import type { DB, InvitesTable } from '@/db/types';
import { isEntityMember, isInstanceAdmin, requireRole, type Role } from './access';
import { recordAudit } from './audit';
import type { Actor, Ctx } from './ctx';
import { Forbidden, InvalidInput, NotFound } from './errors';

export type InviteScope = InvitesTable['scope'];
const TTL_MS = 14 * 24 * 3600e3;
const SHARE_ROLES = ['viewer', 'commenter', 'editor', 'owner'] as const;
const ENTITY_ROLES = ['admin', 'member'] as const;
const SHARE_RANK: Record<string, number> = { viewer: 1, commenter: 2, editor: 3, owner: 4 };
const ENTITY_RANK: Record<string, number> = { member: 1, admin: 2 };
const hash = (v: string) => crypto.createHash('sha256').update(v).digest('hex');
const iso = (ms = Date.now()) => new Date(ms).toISOString();

/** Inside the entity for sharing rules: a member, or an instance admin (they act as admin of every entity). */
export async function isInsider(db: Kysely<DB> | Transaction<DB>, userId: string, entityId: string): Promise<boolean> {
  const m = await db.selectFrom('entity_members').select('user_id').where('entity_id', '=', entityId).where('user_id', '=', userId).executeTakeFirst();
  if (m) return true;
  const u = await db.selectFrom('users').select(['is_instance_admin', 'status']).where('id', '=', userId).executeTakeFirst();
  return Number(u?.is_instance_admin) === 1 && u?.status === 'active';
}

/**
 * Shared by invites and direct sharing. A grantee outside the entity needs allow_external_sharing and can never be owner.
 */
export async function assertGrantAllowed(
  ctx: Ctx, db: Kysely<DB> | Transaction<DB>,
  g: { entityId: string; userIsEntityMember: boolean; role: string },
): Promise<void> {
  if (g.userIsEntityMember) return;
  const e = await db.selectFrom('entities').select('allow_external_sharing').where('id', '=', g.entityId).executeTakeFirst();
  if (!e) throw new NotFound('entity');
  if (Number(e.allow_external_sharing) === 0) throw new Forbidden('external sharing is disabled for this entity');
  if (g.role === 'owner') throw new Forbidden('external collaborators cannot be owners');
}

type Target = { scope: InviteScope; id: string };

/**
 * Authorizes the actor to manage invites (or group grants: `what`) on the target: entity admins for an entity,
 * owners for a project / artifact. Returns the owning entity id.
 */
export async function authorizeTarget(ctx: Ctx, actor: Actor, t: Target, what = 'invites'): Promise<string> {
  if (actor.tokenId) throw new Forbidden(`API tokens cannot manage ${what}`);
  if (t.scope === 'entity') {
    const e = await ctx.db.selectFrom('entities').select('id').where('id', '=', t.id).executeTakeFirst();
    if (!e) throw new NotFound('entity');
    if (await isInstanceAdmin(ctx, actor.userId)) return t.id;
    const m = await isEntityMember(ctx, actor.userId, t.id);
    if (!m) throw new NotFound('entity');
    if (m !== 'admin') throw new Forbidden(`only entity admins can manage entity ${what}`);
    return t.id;
  }
  await requireRole(ctx, actor, { type: t.scope, id: t.id }, 'owner');
  if (t.scope === 'project') {
    return (await ctx.db.selectFrom('projects').select('entity_id').where('id', '=', t.id).executeTakeFirstOrThrow()).entity_id;
  }
  return (await ctx.db.selectFrom('artifacts').select('entity_id').where('id', '=', t.id).executeTakeFirstOrThrow()).entity_id;
}

export async function createInvite(
  ctx: Ctx, actor: Actor, input: { email: string; scope: InviteScope; targetId: string; role: string },
): Promise<{ id: string; url: string; emailed: boolean }> {
  const email = input.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new InvalidInput('valid email required', 'email');
  const roles: readonly string[] = input.scope === 'entity' ? ENTITY_ROLES : SHARE_ROLES;
  if (!roles.includes(input.role)) throw new InvalidInput(`role must be one of ${roles.join(', ')}`, 'role');
  const entityId = await authorizeTarget(ctx, actor, { scope: input.scope, id: input.targetId });

  if (input.scope !== 'entity') {
    const u = await ctx.db.selectFrom('users').select('id').where('email', '=', email).executeTakeFirst();
    const member = !!u && (await isInsider(ctx.db, u.id, entityId));
    await assertGrantAllowed(ctx, ctx.db, { entityId, userIsEntityMember: member, role: input.role });
  }

  const token = `agi_${crypto.randomBytes(32).toString('base64url')}`;
  const id = crypto.randomUUID();
  await ctx.db.transaction().execute(async (trx) => {
    await trx.insertInto('invites').values({
      id, email, scope: input.scope, target_id: input.targetId, role: input.role as InvitesTable['role'],
      token_hash: hash(token), created_by: actor.userId, expires_at: iso(Date.now() + TTL_MS),
      accepted_at: null, accepted_by: null, created_at: iso(),
    }).execute();
    await recordAudit(ctx, {
      actor, action: 'invite.created', targetType: input.scope, targetId: input.targetId, entityId,
      metadata: { inviteId: id, email, role: input.role },
    }, trx);
  });
  const url = `${ctx.config.appUrl}/invite/${token}`;
  const emailed = await sendMail(ctx, {
    to: email, subject: 'You have been invited to ArtifactGate',
    text: `You have been invited to ArtifactGate.\n\nAccept the invite (valid for 14 days):\n${url}\n`,
  });
  return { id, url, emailed };
}

export async function listInvites(ctx: Ctx, actor: Actor, target: Target) {
  await authorizeTarget(ctx, actor, target);
  return ctx.db.selectFrom('invites')
    .select(['id', 'email', 'role', 'expires_at', 'accepted_at', 'created_at'])
    .where('scope', '=', target.scope).where('target_id', '=', target.id).orderBy('created_at').execute();
}

export async function revokeInvite(ctx: Ctx, actor: Actor, id: string): Promise<void> {
  const inv = await ctx.db.selectFrom('invites').selectAll().where('id', '=', id).executeTakeFirst();
  if (!inv) throw new NotFound('invite');
  const entityId = await authorizeTarget(ctx, actor, { scope: inv.scope, id: inv.target_id });
  if (inv.accepted_at) throw new InvalidInput('invite already accepted');
  await ctx.db.transaction().execute(async (trx) => {
    await trx.deleteFrom('invites').where('id', '=', id).execute();
    await recordAudit(ctx, {
      actor, action: 'invite.revoked', targetType: inv.scope, targetId: inv.target_id, entityId,
      metadata: { inviteId: id, email: inv.email },
    }, trx);
  });
}

/** Claims the invite (guarded against double use), applies it without downgrading, audits. False if the target is gone; throws Forbidden if sharing rules now forbid it. */
export async function applyInvite(ctx: Ctx, trx: Transaction<DB>, inv: InvitesTable, userId: string): Promise<boolean> {
  let entityId: string;
  if (inv.scope === 'entity') {
    entityId = inv.target_id;
    if (!(await trx.selectFrom('entities').select('id').where('id', '=', entityId).executeTakeFirst())) return false;
  } else {
    const row = inv.scope === 'project'
      ? await trx.selectFrom('projects').select('entity_id').where('id', '=', inv.target_id).executeTakeFirst()
      : await trx.selectFrom('artifacts').select('entity_id').where('id', '=', inv.target_id).where('deleted_at', 'is', null).executeTakeFirst();
    if (!row) return false;
    entityId = row.entity_id;
    // Re-check at accept time: membership and the entity's sharing policy may have changed since the invite was created.
    await assertGrantAllowed(ctx, trx, { entityId, userIsEntityMember: await isInsider(trx, userId, entityId), role: inv.role });
  }
  const claimed = await trx.updateTable('invites').set({ accepted_at: iso(), accepted_by: userId })
    .where('id', '=', inv.id).where('accepted_at', 'is', null).executeTakeFirst();
  if (Number(claimed.numUpdatedRows) !== 1) return false;

  let role: string = inv.role;
  if (inv.scope === 'entity') {
    const cur = await trx.selectFrom('entity_members').select('role').where('entity_id', '=', entityId).where('user_id', '=', userId).executeTakeFirst();
    if (cur && ENTITY_RANK[cur.role] >= ENTITY_RANK[inv.role]) role = cur.role;
    await trx.insertInto('entity_members')
      .values({ entity_id: entityId, user_id: userId, role: role as 'admin' | 'member', source: 'invite', created_at: iso() })
      .onConflict((oc) => oc.columns(['entity_id', 'user_id']).doUpdateSet({ role: role as 'admin' | 'member' })).execute();
  } else {
    const cur = await trx.selectFrom('share_members').select('role')
      .where('target_type', '=', inv.scope).where('target_id', '=', inv.target_id).where('user_id', '=', userId).executeTakeFirst();
    if (cur && SHARE_RANK[cur.role] >= SHARE_RANK[inv.role]) role = cur.role;
    await trx.insertInto('share_members')
      .values({ target_type: inv.scope, target_id: inv.target_id, user_id: userId, role: role as Role, source: 'invite', created_at: iso() })
      .onConflict((oc) => oc.columns(['target_type', 'target_id', 'user_id']).doUpdateSet({ role: role as Role })).execute();
  }
  await recordAudit(ctx, {
    actor: { userId }, action: 'invite.accepted', targetType: inv.scope, targetId: inv.target_id, entityId,
    metadata: { inviteId: inv.id, role },
  }, trx);
  return true;
}

/** Applies every pending invite for this email inside the caller's transaction; returns how many were applied. */
export async function acceptInvitesForEmail(ctx: Ctx, trx: Transaction<DB>, userId: string, email: string): Promise<number> {
  const pending = await trx.selectFrom('invites').selectAll()
    .where('email', '=', email.trim().toLowerCase()).where('accepted_at', 'is', null).where('expires_at', '>', iso()).execute();
  let n = 0;
  // Share invites before entity ones: each is checked against the membership this user had before this sign-in, not
  // one an entity invite in the same batch just granted. Explicit, since SQL row order isn't (it differs on MySQL).
  pending.sort((a, b) => Number(a.scope === 'entity') - Number(b.scope === 'entity') || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  for (const inv of pending) {
    try {
      if (await applyInvite(ctx, trx, inv, userId)) n++;
    } catch (e) {
      if (!(e instanceof Forbidden)) throw e; // now disallowed: leave unaccepted, keep going
    }
  }
  return n;
}

/** Accepts one invite by token on behalf of a logged-in user whose email matches. Returns where it points. */
export async function acceptInvite(ctx: Ctx, userId: string, token: string): Promise<{ scope: InviteScope; targetId: string }> {
  const inv = await ctx.db.selectFrom('invites').selectAll().where('token_hash', '=', hash(token)).executeTakeFirst();
  if (!inv) throw new InvalidInput('this invite link is not valid');
  if (inv.accepted_at) throw new InvalidInput('this invite has already been used');
  if (Date.parse(inv.expires_at) <= Date.now()) throw new InvalidInput('this invite has expired');
  const user = await ctx.db.selectFrom('users').select(['email', 'status']).where('id', '=', userId).executeTakeFirst();
  if (!user || user.status !== 'active') throw new Forbidden('account is not active');
  if (user.email.trim().toLowerCase() !== inv.email) throw new InvalidInput('this invite is for a different email address');
  const ok = await ctx.db.transaction().execute((trx) => applyInvite(ctx, trx, inv, userId));
  if (!ok) throw new InvalidInput('this invite is no longer valid');
  return { scope: inv.scope, targetId: inv.target_id };
}

/**
 * For the invite page: has this invite already been accepted by this user (e.g. automatically at their first login)?
 * Only then does it reveal where the invite points. Unknown token → null.
 */
export async function inviteStatusForUser(ctx: Ctx, userId: string, token: string): Promise<
  { acceptedByMe: true; scope: InviteScope; targetId: string; entitySlug?: string } | { acceptedByMe: false } | null
> {
  const inv = await ctx.db.selectFrom('invites').select(['scope', 'target_id', 'accepted_by']).where('token_hash', '=', hash(token)).executeTakeFirst();
  if (!inv) return null;
  if (inv.accepted_by !== userId) return { acceptedByMe: false };
  if (inv.scope !== 'entity') return { acceptedByMe: true, scope: inv.scope, targetId: inv.target_id };
  const e = await ctx.db.selectFrom('entities').select('slug').where('id', '=', inv.target_id).executeTakeFirst();
  return { acceptedByMe: true, scope: 'entity', targetId: inv.target_id, ...(e && { entitySlug: e.slug }) };
}
