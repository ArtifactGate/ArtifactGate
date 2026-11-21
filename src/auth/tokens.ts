import crypto from 'node:crypto';
import { recordAudit } from '@/domain/audit';
import { isSystem, type Actor, type AnyActor, type Ctx } from '@/domain/ctx';
import type { Transaction } from 'kysely';
import type { DB } from '@/db/types';
import { isEntityMember, isInstanceAdmin } from '@/domain/access';
import { listEntities } from '@/domain/entities';
import { getProject } from '@/domain/projects';
import { Forbidden, InvalidInput, NotFound } from '@/domain/errors';
import { requireInstanceAdmin } from '@/domain/users';

const TOKEN = /^ag_[A-Za-z0-9_-]{43}$/;
const LAST_USED_EVERY_MS = 60_000;
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

/**
 * Personal API token. Plaintext is returned once; only its sha256 is stored.
 * Users mint for themselves (not via another token); the CLI (SYSTEM) passes `userId`.
 */
export async function createApiToken(
  ctx: Ctx, actor: AnyActor,
  input: { name: string; scope: 'read' | 'write'; entityId?: string; projectId?: string; expiresAt?: string; userId?: string },
): Promise<{ id: string; token: string }> {
  if (!isSystem(actor) && actor.tokenId) throw new Forbidden('tokens cannot mint tokens');
  const userId = isSystem(actor) ? input.userId : actor.userId;
  if (!userId) throw new InvalidInput('userId required', 'userId');
  if (!isSystem(actor) && !(await canCreateTokens(ctx, userId))) throw new Forbidden('API tokens are turned off for your account');
  if (!input.name.trim()) throw new InvalidInput('name required', 'name');
  if (input.scope !== 'read' && input.scope !== 'write') throw new InvalidInput('scope must be read or write', 'scope');
  if (input.expiresAt && Number.isNaN(Date.parse(input.expiresAt))) throw new InvalidInput('expiresAt must be ISO-8601', 'expiresAt');
  // Narrowing must name places the user can see: entity_id lands on the audit event, so an unchecked one writes into another tenant's log.
  if (!isSystem(actor) && input.entityId && !(await listEntities(ctx, actor)).some((e) => e.id === input.entityId)) throw new NotFound('entity');
  let entityId = input.entityId;
  if (!isSystem(actor) && input.projectId) {
    const p = await getProject(ctx, actor, input.projectId);
    if (entityId && p.entity_id !== entityId) throw new NotFound('project');
    entityId = p.entity_id; // a project token is an entity token too (and the audit event lands in that entity)
  }

  return ctx.db.transaction().execute((trx) => insertApiToken(ctx, trx, actor, userId, { ...input, entityId }));
}

/**
 * Writes a new token row (+ audit) for `userId`; callers have done every check. The plaintext is returned once,
 * only its sha256 is stored. Shared by personal tokens, service-account tokens and rotation.
 */
export async function insertApiToken(
  ctx: Ctx, trx: Transaction<DB>, actor: AnyActor, userId: string,
  input: { name: string; scope: 'read' | 'write'; entityId?: string | null; projectId?: string | null; expiresAt?: string | null },
): Promise<{ id: string; token: string }> {
  const token = `ag_${crypto.randomBytes(32).toString('base64url')}`;
  const id = crypto.randomUUID();
  await trx.insertInto('api_tokens').values({
    id, user_id: userId, name: input.name.trim(), token_hash: sha256(token), scope: input.scope,
    entity_id: input.entityId ?? null, project_id: input.projectId ?? null,
    last_used_at: null, expires_at: input.expiresAt ? new Date(input.expiresAt).toISOString() : null, revoked_at: null,
    created_at: new Date().toISOString(),
  }).execute();
  await recordAudit(ctx, { actor, action: 'token.created', targetType: 'token', targetId: id, entityId: input.entityId ?? undefined, metadata: { userId, scope: input.scope } }, trx);
  return { id, token };
}

/** Who may manage a token: its owner (signed in or SYSTEM), an instance admin, or — for a service account's token —
 * an admin of that account's entity. Never through another token. */
async function canManageToken(
  ctx: Ctx, actor: AnyActor, owner: { user_id: string; kind: string; service_entity_id: string | null }, mode: 'revoke' | 'rotate' = 'revoke',
): Promise<boolean> {
  if (isSystem(actor)) return true;
  if (actor.tokenId) return false;
  if (owner.user_id === actor.userId) return true;
  // Rotating hands back a fresh secret: an instance admin may revoke anyone's token, but never get a working
  // credential for someone else's personal account that way.
  // Service tokens are not a person's credential: instance admins may rotate those (they can create them too).
  if ((mode === 'revoke' || owner.kind === 'service') && await isInstanceAdmin(ctx, actor.userId)) return true;
  if (owner.kind === 'service' && owner.service_entity_id) return (await isEntityMember(ctx, actor.userId, owner.service_entity_id)) === 'admin';
  return false;
}

const tokenWithOwner = (ctx: Ctx, tokenId: string) => ctx.db.selectFrom('api_tokens as t').innerJoin('users as u', 'u.id', 't.user_id')
  .select(['t.user_id', 't.entity_id', 't.project_id', 't.name', 't.scope', 't.expires_at', 't.revoked_at', 'u.kind', 'u.service_entity_id', 'u.status', 'u.service_locked'])
  .where('t.id', '=', tokenId).executeTakeFirst();

/**
 * Replaces a live token with a new one with the same name, scope, narrowing and expiry, and revokes the old one, in
 * one transaction. The new plaintext is returned once. Same rights as revoking.
 */
export async function rotateApiToken(ctx: Ctx, actor: AnyActor, tokenId: string): Promise<{ id: string; token: string }> {
  const row = await tokenWithOwner(ctx, tokenId);
  if (!row || !(await canManageToken(ctx, actor, row, 'rotate'))) throw new NotFound('token');
  if (row.revoked_at) throw new InvalidInput('this token is revoked: create a new one instead', 'tokenId');
  if (row.status !== 'active') throw new InvalidInput('the account is deactivated', 'tokenId');
  if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) throw new InvalidInput('this token has expired: create a new one instead', 'tokenId');
  // Rotation mints a token: a person whose tokens an admin turned off can't get a fresh one this way.
  if (row.kind === 'person' && !isSystem(actor) && !(await canCreateTokens(ctx, row.user_id))) throw new Forbidden('API tokens are turned off for this account');
  if (row.kind === 'service' && Number(row.service_locked) === 1) throw new Forbidden('an instance admin has locked this service account');
  return ctx.db.transaction().execute(async (trx) => {
    const r = await trx.updateTable('api_tokens').set({ revoked_at: new Date().toISOString() }).where('id', '=', tokenId).where('revoked_at', 'is', null).executeTakeFirst();
    if (Number(r.numUpdatedRows) !== 1) throw new InvalidInput('this token was just revoked', 'tokenId'); // a concurrent rotate/revoke won
    await recordAudit(ctx, { actor, action: 'token.rotated', targetType: 'token', targetId: tokenId, entityId: row.entity_id ?? undefined }, trx);
    return insertApiToken(ctx, trx, actor, row.user_id, { name: row.name, scope: row.scope, entityId: row.entity_id, projectId: row.project_id, expiresAt: row.expires_at });
  });
}

/** Parses `Authorization: Bearer ag_…`. Returns null for anything that isn't a live token of an active user. */
export async function authenticateBearer(ctx: Ctx, header: string | null, ip?: string): Promise<Actor | null> {
  const m = /^Bearer (\S+)$/.exec(header ?? '');
  if (!m || !TOKEN.test(m[1])) return null;
  // Lookup is by sha256 of the presented token: timing reveals nothing usable about stored tokens.
  const row = await ctx.db.selectFrom('api_tokens as t').innerJoin('users as u', 'u.id', 't.user_id')
    .select(['t.id', 't.user_id', 't.scope', 't.entity_id', 't.project_id', 't.expires_at', 't.revoked_at', 't.last_used_at', 'u.status'])
    .where('t.token_hash', '=', sha256(m[1])).executeTakeFirst();
  if (!row || row.revoked_at || row.status !== 'active') return null;
  if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) return null;
  // One write per token per minute at most: an agent making many calls shouldn't turn every read into a DB write.
  const now = Date.now();
  if (!row.last_used_at || now - Date.parse(row.last_used_at) >= LAST_USED_EVERY_MS) {
    await ctx.db.updateTable('api_tokens').set({ last_used_at: new Date(now).toISOString() }).where('id', '=', row.id).execute();
  }
  return { userId: row.user_id, tokenId: row.id, tokenScope: row.scope, tokenEntityId: row.entity_id ?? undefined, tokenProjectId: row.project_id ?? undefined, ip };
}

/** Owner, instance admin (signed in, not via a token), a service account's entity admins, or SYSTEM may revoke. */
export async function revokeApiToken(ctx: Ctx, actor: AnyActor, tokenId: string): Promise<void> {
  const row = await tokenWithOwner(ctx, tokenId);
  if (!row || !(await canManageToken(ctx, actor, row))) throw new NotFound('token');
  await ctx.db.transaction().execute(async (trx) => {
    await trx.updateTable('api_tokens').set({ revoked_at: new Date().toISOString() }).where('id', '=', tokenId).where('revoked_at', 'is', null).execute();
    await recordAudit(ctx, { actor, action: 'token.revoked', targetType: 'token', targetId: tokenId, entityId: row.entity_id ?? undefined }, trx);
  });
}

/** The actor's own tokens (or, for instance admins, `userId`'s), newest first. Never returns the hash. */
export async function listApiTokens(ctx: Ctx, actor: Actor, userId = actor.userId) {
  if (actor.tokenId) throw new Forbidden('API tokens cannot list tokens');
  if (userId !== actor.userId) await requireInstanceAdmin(ctx, actor);
  const rows = await ctx.db.selectFrom('api_tokens as t')
    .leftJoin('entities as e', 'e.id', 't.entity_id').leftJoin('projects as p', 'p.id', 't.project_id')
    .select(['t.id', 't.name', 't.scope', 't.entity_id', 'e.slug as entity_slug', 't.project_id', 'p.name as project_name',
      't.last_used_at', 't.expires_at', 't.revoked_at', 't.created_at'])
    .where('t.user_id', '=', userId).orderBy('t.created_at', 'desc').execute();
  return rows.map((r) => ({
    id: r.id, name: r.name, scope: r.scope, entityId: r.entity_id, entitySlug: r.entity_slug, projectId: r.project_id, projectName: r.project_name,
    lastUsedAt: r.last_used_at, expiresAt: r.expires_at, revokedAt: r.revoked_at, createdAt: r.created_at,
  }));
}

export async function canCreateTokens(ctx: Ctx, userId: string): Promise<boolean> {
  const u = await ctx.db.selectFrom('users').select('can_create_tokens').where('id', '=', userId).executeTakeFirst();
  return !!u && Number(u.can_create_tokens) === 1;
}

/** Instance admin: allow/forbid a user to create tokens. Forbidding also revokes their live tokens. */
export async function setTokenPermission(ctx: Ctx, actor: Actor, userId: string, allowed: boolean): Promise<void> {
  await requireInstanceAdmin(ctx, actor);
  const now = new Date().toISOString();
  await ctx.db.transaction().execute(async (trx) => {
    const u = await trx.selectFrom('users').select('kind').where('id', '=', userId).executeTakeFirst();
    if (!u) throw new NotFound('user');
    // Service accounts never mint tokens themselves (can_create_tokens stays 0): the switch locks out its entity admins instead.
    await trx.updateTable('users').set(u.kind === 'service' ? { service_locked: allowed ? 0 : 1 } : { can_create_tokens: allowed ? 1 : 0 }).where('id', '=', userId).execute();
    let revoked = 0;
    if (!allowed) {
      const res = await trx.updateTable('api_tokens').set({ revoked_at: now }).where('user_id', '=', userId).where('revoked_at', 'is', null).executeTakeFirst();
      revoked = Number(res.numUpdatedRows);
    }
    await recordAudit(ctx, { actor, action: allowed ? 'user.tokens_allowed' : 'user.tokens_forbidden', targetType: 'user', targetId: userId, metadata: { revoked } }, trx);
  });
}
