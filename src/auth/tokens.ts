import crypto from 'node:crypto';
import { recordAudit } from '@/domain/audit';
import { isSystem, type Actor, type AnyActor, type Ctx } from '@/domain/ctx';
import { Forbidden, InvalidInput, NotFound } from '@/domain/errors';

const TOKEN = /^ag_[A-Za-z0-9_-]{43}$/;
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
  if (!input.name.trim()) throw new InvalidInput('name required', 'name');
  if (input.scope !== 'read' && input.scope !== 'write') throw new InvalidInput('scope must be read or write', 'scope');
  if (input.expiresAt && Number.isNaN(Date.parse(input.expiresAt))) throw new InvalidInput('expiresAt must be ISO-8601', 'expiresAt');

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
    .select(['t.id', 't.user_id', 't.scope', 't.entity_id', 't.project_id', 't.expires_at', 't.revoked_at', 'u.status'])
    .where('t.token_hash', '=', sha256(m[1])).executeTakeFirst();
  if (!row || row.revoked_at || row.status !== 'active') return null;
  if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) return null;
  await ctx.db.updateTable('api_tokens').set({ last_used_at: new Date().toISOString() }).where('id', '=', row.id).execute();
  return { userId: row.user_id, tokenId: row.id, tokenScope: row.scope, tokenEntityId: row.entity_id ?? undefined, tokenProjectId: row.project_id ?? undefined, ip };
}

export async function revokeApiToken(ctx: Ctx, actor: AnyActor, tokenId: string): Promise<void> {
  const row = await ctx.db.selectFrom('api_tokens').select(['user_id', 'entity_id']).where('id', '=', tokenId).executeTakeFirst();
  if (!row || (!isSystem(actor) && row.user_id !== actor.userId)) throw new NotFound('token');
  await ctx.db.transaction().execute(async (trx) => {
    await trx.updateTable('api_tokens').set({ revoked_at: new Date().toISOString() }).where('id', '=', tokenId).where('revoked_at', 'is', null).execute();
    await recordAudit(ctx, { actor, action: 'token.revoked', targetType: 'token', targetId: tokenId, entityId: row.entity_id ?? undefined }, trx);
  });
}

/** The actor's own tokens, newest first. Never returns the hash. */
export async function listApiTokens(ctx: Ctx, actor: Actor) {
  if (actor.tokenId) throw new Forbidden('API tokens cannot list tokens');
  const rows = await ctx.db.selectFrom('api_tokens as t')
    .leftJoin('entities as e', 'e.id', 't.entity_id').leftJoin('projects as p', 'p.id', 't.project_id')
    .select(['t.id', 't.name', 't.scope', 't.entity_id', 'e.slug as entity_slug', 't.project_id', 'p.name as project_name',
      't.last_used_at', 't.expires_at', 't.revoked_at', 't.created_at'])
    .where('t.user_id', '=', actor.userId).orderBy('t.created_at', 'desc').execute();
  return rows.map((r) => ({
    id: r.id, name: r.name, scope: r.scope, entityId: r.entity_id, entitySlug: r.entity_slug, projectId: r.project_id, projectName: r.project_name,
    lastUsedAt: r.last_used_at, expiresAt: r.expires_at, revokedAt: r.revoked_at, createdAt: r.created_at,
  }));
}
