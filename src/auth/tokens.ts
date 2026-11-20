import crypto from 'node:crypto';
import { recordAudit } from '@/domain/audit';
import { isSystem, type Actor, type AnyActor, type Ctx } from '@/domain/ctx';
import { isInstanceAdmin } from '@/domain/access';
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
  if (!isSystem(actor) && input.projectId) {
    const p = await getProject(ctx, actor, input.projectId);
    if (input.entityId && p.entity_id !== input.entityId) throw new NotFound('project');
  }

  const token = `ag_${crypto.randomBytes(32).toString('base64url')}`;
  const id = crypto.randomUUID();
  await ctx.db.transaction().execute(async (trx) => {
    await trx.insertInto('api_tokens').values({
      id, user_id: userId, name: input.name.trim(), token_hash: sha256(token), scope: input.scope,
      entity_id: input.entityId ?? null, project_id: input.projectId ?? null,
      last_used_at: null, expires_at: input.expiresAt ? new Date(input.expiresAt).toISOString() : null, revoked_at: null,
      created_at: new Date().toISOString(),
    }).execute();
    await recordAudit(ctx, { actor, action: 'token.created', targetType: 'token', targetId: id, entityId: input.entityId, metadata: { userId, scope: input.scope } }, trx);
  });
  return { id, token };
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

/** Owner, instance admin (signed in, not via a token) or SYSTEM may revoke. */
export async function revokeApiToken(ctx: Ctx, actor: AnyActor, tokenId: string): Promise<void> {
  const row = await ctx.db.selectFrom('api_tokens').select(['user_id', 'entity_id']).where('id', '=', tokenId).executeTakeFirst();
  const allowed = row && (isSystem(actor) || row.user_id === actor.userId || (!actor.tokenId && await isInstanceAdmin(ctx, actor.userId)));
  if (!row || !allowed) throw new NotFound('token');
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
    const r = await trx.updateTable('users').set({ can_create_tokens: allowed ? 1 : 0 }).where('id', '=', userId).executeTakeFirst();
    if (!Number(r.numUpdatedRows)) throw new NotFound('user');
    let revoked = 0;
    if (!allowed) {
      const res = await trx.updateTable('api_tokens').set({ revoked_at: now }).where('user_id', '=', userId).where('revoked_at', 'is', null).executeTakeFirst();
      revoked = Number(res.numUpdatedRows);
    }
    await recordAudit(ctx, { actor, action: allowed ? 'user.tokens_allowed' : 'user.tokens_forbidden', targetType: 'user', targetId: userId, metadata: { revoked } }, trx);
  });
}
