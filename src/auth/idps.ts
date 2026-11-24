import crypto from 'node:crypto';
import { decryptSecret, encryptSecret } from '@/crypto';
import { forgetProviderKeys } from '@/auth/jwks-cache';
import { recordAudit } from '@/domain/audit';
import { isInstanceAdmin } from '@/domain/access';
import { isSystem, SYSTEM, type AnyActor, type Ctx } from '@/domain/ctx';
import { Forbidden, InvalidInput, NotFound } from '@/domain/errors';

export type IdpPublic = { id: string; kind: 'google' | 'oidc'; name: string; issuer: string; clientId: string; enabled: boolean };
type IdpInput = { kind: 'google' | 'oidc'; name: string; issuer: string; clientId: string; clientSecret: string };

async function requireAdmin(ctx: Ctx, actor: AnyActor) {
  if (isSystem(actor)) return;
  if (actor.tokenId || !(await isInstanceAdmin(ctx, actor.userId))) throw new Forbidden('instance admin only');
}

function normalizeIssuer(raw: string): string {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { throw new InvalidInput('issuer must be a URL', 'issuer'); }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new InvalidInput('issuer must be https (http only for localhost)', 'issuer');
  // Stored verbatim: OIDC issuers are compared as exact strings (trailing slash is significant).
  return raw.trim();
}

const toPublic = (r: { id: string; kind: 'google' | 'oidc'; name: string; issuer: string; client_id: string; enabled: number | boolean }): IdpPublic =>
  ({ id: r.id, kind: r.kind, name: r.name, issuer: r.issuer, clientId: r.client_id, enabled: Number(r.enabled) === 1 });

export async function createIdp(ctx: Ctx, actor: AnyActor, input: IdpInput): Promise<{ id: string }> {
  await requireAdmin(ctx, actor);
  const issuer = normalizeIssuer(input.issuer);
  if (!input.name.trim()) throw new InvalidInput('name required', 'name');
  if (!input.clientId.trim()) throw new InvalidInput('clientId required', 'clientId');
  const id = crypto.randomUUID();
  await ctx.db.transaction().execute(async (trx) => {
    // One provider per issuer: "https://x" and "https://x/" are the same provider to people (logins bind on the exact string).
    const bare = issuer.replace(/\/+$/, '');
    const taken = (await trx.selectFrom('identity_providers').select('issuer').execute()).some((r) => r.issuer.replace(/\/+$/, '') === bare);
    if (taken) throw new InvalidInput('a provider with this issuer already exists', 'issuer');
    await trx.insertInto('identity_providers').values({
      id, kind: input.kind, name: input.name.trim(), issuer, client_id: input.clientId.trim(),
      // column is NOT NULL: a public (PKCE) client stores the encryption of ''
      client_secret_enc: encryptSecret(ctx.config.appSecret, input.clientSecret), enabled: 1, created_at: new Date().toISOString(),
    }).execute();
    await recordAudit(ctx, { actor, action: 'idp.created', targetType: 'idp', targetId: id, metadata: { issuer, kind: input.kind } }, trx);
  });
  return { id };
}

/** `clientSecret: ''` clears the secret (public client, PKCE only). */
export async function updateIdp(ctx: Ctx, actor: AnyActor, id: string, patch: Partial<Pick<IdpInput, 'name' | 'clientId' | 'clientSecret'>> & { enabled?: boolean }): Promise<void> {
  await requireAdmin(ctx, actor);
  const set: Record<string, string | number> = {};
  if (patch.name !== undefined) {
    if (!patch.name.trim()) throw new InvalidInput('name required', 'name');
    set.name = patch.name.trim();
  }
  if (patch.clientId !== undefined) {
    if (!patch.clientId.trim()) throw new InvalidInput('clientId required', 'clientId');
    set.client_id = patch.clientId.trim();
  }
  if (patch.clientSecret !== undefined) set.client_secret_enc = encryptSecret(ctx.config.appSecret, patch.clientSecret);
  if (patch.enabled !== undefined) set.enabled = patch.enabled ? 1 : 0;
  if (!Object.keys(set).length) return;
  await ctx.db.transaction().execute(async (trx) => {
    const r = await trx.selectFrom('identity_providers').select('issuer').where('id', '=', id).executeTakeFirst();
    if (!r) throw new NotFound('identity provider');
    await trx.updateTable('identity_providers').set(set).where('id', '=', id).execute();
    forgetProviderKeys(r.issuer);
    await recordAudit(ctx, { actor, action: 'idp.updated', targetType: 'idp', targetId: id, metadata: { fields: Object.keys(patch) } }, trx);
  });
}

export async function listIdps(ctx: Ctx, opts: { enabledOnly: boolean }): Promise<IdpPublic[]> {
  let q = ctx.db.selectFrom('identity_providers').select(['id', 'kind', 'name', 'issuer', 'client_id', 'enabled']).orderBy('created_at');
  if (opts.enabledOnly) q = q.where('enabled', '=', 1);
  return (await q.execute()).map(toPublic);
}

/** Internal: includes the decrypted client secret. Never expose to clients. */
export async function getIdpWithSecret(ctx: Ctx, id: string): Promise<(IdpPublic & { clientSecret: string }) | null> {
  const r = await ctx.db.selectFrom('identity_providers').selectAll().where('id', '=', id).executeTakeFirst();
  return r ? { ...toPublic(r), clientSecret: decryptSecret(ctx.config.appSecret, r.client_secret_enc) } : null;
}

export async function bootstrapIdpFromEnv(ctx: Ctx): Promise<void> {
  const o = ctx.config.oidc;
  if (!o) return;
  const issuer = normalizeIssuer(o.issuer);
  const bare = issuer.replace(/\/+$/, '');
  const exists = (await ctx.db.selectFrom('identity_providers').select('issuer').execute()).some((r) => r.issuer.replace(/\/+$/, '') === bare);
  if (exists) return;
  await createIdp(ctx, SYSTEM, {
    kind: bare === 'https://accounts.google.com' ? 'google' : 'oidc',
    name: o.name || new URL(issuer).host, issuer, clientId: o.clientId, clientSecret: o.clientSecret ?? '',
  });
}

/** Login identities bound to this user (own account page only; the caller passes the session's userId). */
export async function listIdentities(ctx: Ctx, userId: string) {
  const rows = await ctx.db.selectFrom('identities as i').leftJoin('identity_providers as p', 'p.id', 'i.provider_id')
    .select(['i.id', 'i.provider_id', 'p.name', 'i.issuer', 'i.email', 'i.created_at'])
    .where('i.user_id', '=', userId).orderBy('i.created_at').execute();
  return rows.map((r) => ({ id: r.id, providerId: r.provider_id, providerName: r.name ?? r.issuer, issuer: r.issuer, email: r.email, createdAt: r.created_at }));
}
