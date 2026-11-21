import crypto from 'node:crypto';
import { insertApiToken } from '@/auth/tokens';
import { recordAudit } from './audit';
import type { Actor, Ctx } from './ctx';
import { requireEntityAdmin } from './entities';
import { Forbidden, InvalidInput, NotFound } from './errors';
import { ensureUser } from './users';

/**
 * Service accounts: users of kind 'service' that only ever act through API tokens (CI, bots, shared agents), so
 * access doesn't hang on one person's account. Each belongs to one entity, whose admins create it, manage its tokens
 * and deactivate it. It is an ordinary entity member for access: share projects with it by its address. It has no
 * identity and no password, and its `.invalid` address can never be verified, so it can never sign in
 * (admission also refuses kind 'service').
 */
export type ServiceAccount = {
  id: string; name: string; email: string; status: 'active' | 'deactivated'; createdAt: string;
  tokens: { id: string; name: string; scope: 'read' | 'write'; projectId: string | null; projectName: string | null; lastUsedAt: string | null; expiresAt: string | null; revokedAt: string | null; createdAt: string }[];
};

const NAME_MAX = 80;

export async function createServiceAccount(ctx: Ctx, actor: Actor, input: { entityId: string; name: string }): Promise<{ id: string; email: string }> {
  await requireEntityAdmin(ctx, actor, input.entityId);
  const name = input.name.trim();
  if (!name) throw new InvalidInput('name required', 'name');
  if (name.length > NAME_MAX) throw new InvalidInput(`name must be at most ${NAME_MAX} characters`, 'name');
  const e = await ctx.db.selectFrom('entities').select('slug').where('id', '=', input.entityId).executeTakeFirstOrThrow();
  void e;
  const email = `svc-${crypto.randomBytes(8).toString('hex')}@service.invalid`; // fixed domain: the address says nothing about its entity
  return ctx.db.transaction().execute(async (trx) => {
    const u = await ensureUser(ctx, actor, { email, name }, trx); // the only user-creating path
    await trx.updateTable('users').set({ kind: 'service', service_entity_id: input.entityId, can_create_tokens: 0 }).where('id', '=', u.id).execute();
    await trx.insertInto('entity_members').values({ entity_id: input.entityId, user_id: u.id, role: 'member', source: 'service', created_at: new Date().toISOString() }).execute();
    await recordAudit(ctx, { actor, action: 'service_account.created', targetType: 'user', targetId: u.id, entityId: input.entityId, metadata: { name } }, trx);
    return { id: u.id, email };
  });
}

/** The service account (with its entity) — NotFound unless the actor administers that entity. */
async function loadService(ctx: Ctx, actor: Actor, serviceId: string) {
  const u = await ctx.db.selectFrom('users').select(['id', 'name', 'email', 'status', 'kind', 'service_entity_id', 'service_locked']).where('id', '=', serviceId).executeTakeFirst();
  if (!u || u.kind !== 'service' || !u.service_entity_id) throw new NotFound('service account');
  await requireEntityAdmin(ctx, actor, u.service_entity_id).catch(() => { throw new NotFound('service account'); });
  return { ...u, entityId: u.service_entity_id };
}

export async function listServiceAccounts(ctx: Ctx, actor: Actor, entityId: string): Promise<ServiceAccount[]> {
  await requireEntityAdmin(ctx, actor, entityId);
  const users = await ctx.db.selectFrom('users').select(['id', 'name', 'email', 'status', 'created_at'])
    .where('kind', '=', 'service').where('service_entity_id', '=', entityId).orderBy('name').execute();
  const tokens = users.length ? await ctx.db.selectFrom('api_tokens as t').leftJoin('projects as p', 'p.id', 't.project_id')
    .select(['t.id', 't.user_id', 't.name', 't.scope', 't.project_id', 'p.name as project_name', 't.last_used_at', 't.expires_at', 't.revoked_at', 't.created_at'])
    .where('t.user_id', 'in', users.map((u) => u.id)).orderBy('t.created_at', 'desc').execute() : [];
  return users.map((u) => ({
    id: u.id, name: u.name, email: u.email, status: u.status, createdAt: u.created_at,
    tokens: tokens.filter((t) => t.user_id === u.id).map((t) => ({
      id: t.id, name: t.name, scope: t.scope, projectId: t.project_id, projectName: t.project_name,
      lastUsedAt: t.last_used_at, expiresAt: t.expires_at, revokedAt: t.revoked_at, createdAt: t.created_at,
    })),
  }));
}

/** A token for a service account, always narrowed to its entity (and optionally one of the entity's projects). */
export async function createServiceToken(
  ctx: Ctx, actor: Actor, input: { serviceId: string; name: string; scope: 'read' | 'write'; projectId?: string; expiresAt?: string },
): Promise<{ id: string; token: string }> {
  const svc = await loadService(ctx, actor, input.serviceId);
  if (svc.status !== 'active') throw new InvalidInput('this service account is deactivated', 'serviceId');
  if (Number(svc.service_locked) === 1) throw new Forbidden('an instance admin has locked this service account');
  if (!input.name.trim()) throw new InvalidInput('name required', 'name');
  if (input.scope !== 'read' && input.scope !== 'write') throw new InvalidInput('scope must be read or write', 'scope');
  if (input.expiresAt && Number.isNaN(Date.parse(input.expiresAt))) throw new InvalidInput('expiresAt must be ISO-8601', 'expiresAt');
  if (input.projectId) {
    const p = await ctx.db.selectFrom('projects').select('entity_id').where('id', '=', input.projectId).executeTakeFirst();
    if (!p || p.entity_id !== svc.entityId) throw new NotFound('project');
  }
  return ctx.db.transaction().execute((trx) => insertApiToken(ctx, trx, actor, svc.id, {
    name: input.name, scope: input.scope, entityId: svc.entityId, projectId: input.projectId ?? null, expiresAt: input.expiresAt ?? null,
  }));
}

/** Deactivate (tokens revoked, stays in history) or reactivate a service account. */
export async function setServiceAccountActive(ctx: Ctx, actor: Actor, serviceId: string, active: boolean): Promise<void> {
  const svc = await loadService(ctx, actor, serviceId);
  if (Number(svc.service_locked) === 1) throw new Forbidden('an instance admin has locked this service account; only they can reactivate it');
  const now = new Date().toISOString();
  await ctx.db.transaction().execute(async (trx) => {
    await trx.updateTable('users').set({ status: active ? 'active' : 'deactivated' }).where('id', '=', svc.id).execute();
    if (!active) await trx.updateTable('api_tokens').set({ revoked_at: now }).where('user_id', '=', svc.id).where('revoked_at', 'is', null).execute();
    await recordAudit(ctx, { actor, action: active ? 'service_account.reactivated' : 'service_account.deactivated', targetType: 'user', targetId: svc.id, entityId: svc.entityId }, trx);
  });
}
