import crypto from 'node:crypto';
import type { Ctx } from '@/domain/ctx';
import { SYSTEM, type Actor } from '@/domain/ctx';
import { recordAudit } from '@/domain/audit';
import { insertApiToken } from './tokens';

/**
 * OAuth 2.1 authorization server for MCP clients (MCP authorization spec): RFC 9728 protected-resource metadata,
 * RFC 8414 server metadata, RFC 7591 dynamic registration (public clients only), authorization code + PKCE S256,
 * rotating refresh tokens. Access tokens are ordinary `ag_` API tokens of the signed-in user (1 h), so every
 * existing check (scope, revocation, tokens turned off, deactivation) applies; they show up under API tokens.
 */
export const ACCESS_TTL_S = 3600;
const REFRESH_TTL_MS = 30 * 86_400_000;
const CODE_TTL_MS = 2 * 60_000;
const MAX_CLIENTS = 10_000;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const hash = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const random = (n = 32) => crypto.randomBytes(n).toString('base64url');

export class OAuthError extends Error {
  constructor(readonly error: string, readonly description: string, readonly status = 400) { super(description); }
}

export const resourceUrl = (ctx: Ctx) => `${ctx.config.appUrl}/mcp`;

export function protectedResourceMetadata(ctx: Ctx) {
  return {
    resource: resourceUrl(ctx), authorization_servers: [ctx.config.appUrl], scopes_supported: ['read', 'write'],
    bearer_methods_supported: ['header'], resource_name: 'ArtifactGate', resource_documentation: `${ctx.config.appUrl}/docs`,
  };
}

export function authorizationServerMetadata(ctx: Ctx) {
  const base = ctx.config.appUrl;
  return {
    issuer: base, authorization_endpoint: `${base}/oauth/authorize`, token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`, scopes_supported: ['read', 'write'],
    response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
    authorization_response_iss_parameter_supported: true,
  };
}

// ── Dynamic client registration ──────────────────────────────────────────────

const BANNED_SCHEMES = new Set(['javascript:', 'data:', 'file:', 'vbscript:', 'about:', 'blob:', 'ws:', 'wss:', 'ftp:', 'mailto:', 'tel:']);
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** https anywhere, http only to this machine (RFC 8252 loopback), or a native app's private scheme (cursor://…). */
export function checkRedirectUri(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length > 2000) throw new OAuthError('invalid_redirect_uri', 'redirect_uris must be URLs of at most 2000 characters');
  let u: URL;
  try { u = new URL(raw); } catch { throw new OAuthError('invalid_redirect_uri', `not a URL: ${raw.slice(0, 100)}`); }
  if (u.hash) throw new OAuthError('invalid_redirect_uri', 'redirect URIs cannot have a fragment');
  if (u.username || u.password) throw new OAuthError('invalid_redirect_uri', 'redirect URIs cannot carry credentials');
  if (u.protocol === 'https:') return raw;
  if (u.protocol === 'http:') {
    if (!LOOPBACK.has(u.hostname)) throw new OAuthError('invalid_redirect_uri', 'http redirect URIs must point to this machine (127.0.0.1, localhost, [::1]); use https otherwise');
    return raw;
  }
  if (BANNED_SCHEMES.has(u.protocol) || !/^[a-z][a-z0-9+.-]*:$/.test(u.protocol)) throw new OAuthError('invalid_redirect_uri', `scheme ${u.protocol} is not allowed`);
  return raw;
}

export async function registerClient(ctx: Ctx, body: Record<string, unknown>) {
  if (!Array.isArray(body.redirect_uris) || !body.redirect_uris.length || body.redirect_uris.length > 10) {
    throw new OAuthError('invalid_redirect_uri', 'redirect_uris: 1 to 10 URLs');
  }
  const uris = body.redirect_uris.map(checkRedirectUri);
  const method = body.token_endpoint_auth_method ?? 'none';
  if (method !== 'none') throw new OAuthError('invalid_client_metadata', 'only public clients (token_endpoint_auth_method "none", with PKCE) are supported');
  for (const [k, allowed] of [['grant_types', ['authorization_code', 'refresh_token']], ['response_types', ['code']]] as const) {
    const v = body[k];
    if (v !== undefined && (!Array.isArray(v) || v.some((x) => !(allowed as readonly string[]).includes(x)))) throw new OAuthError('invalid_client_metadata', `${k}: only ${allowed.join(', ')}`);
  }
  const name = typeof body.client_name === 'string' ? body.client_name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 100) : '';
  const { n } = await ctx.db.selectFrom('oauth_clients').select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow();
  if (Number(n) >= MAX_CLIENTS) throw new OAuthError('temporarily_unavailable', 'too many registered clients; try again later', 503);
  const id = `mcp_${random(16)}`;
  const now = new Date();
  await ctx.db.insertInto('oauth_clients').values({ id, name: name || 'MCP client', redirect_uris: JSON.stringify(uris), created_at: now.toISOString(), last_used_at: null }).execute();
  await recordAudit(ctx, { actor: SYSTEM, action: 'token.oauth_client_registered', targetType: 'oauth_client', targetId: id, metadata: { name: name || 'MCP client', redirectUris: uris } });
  return {
    client_id: id, client_name: name || 'MCP client', redirect_uris: uris, client_id_issued_at: Math.floor(now.getTime() / 1000),
    token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
  };
}

/** Exact match, except loopback http where any port is fine (RFC 8252 §7.3: native apps pick a free port). */
export function redirectMatches(registered: string, given: string): boolean {
  if (registered === given) return true;
  try {
    const a = new URL(registered);
    const b = new URL(given);
    return a.protocol === 'http:' && b.protocol === 'http:' && LOOPBACK.has(a.hostname) && a.hostname === b.hostname
      && a.pathname === b.pathname && a.search === b.search;
  } catch {
    return false;
  }
}

// ── Authorization ────────────────────────────────────────────────────────────

export type AuthorizeRequest = { clientId: string; clientName: string; redirectUri: string; challenge: string; state: string | null; scope: 'read' | 'write' };

/**
 * Validates /oauth/authorize. `fatal` errors (unknown client, bad redirect) must be shown, never redirected
 * (RFC 6749 §4.1.2.1: no open redirect); `redirect` errors go back to the client with ?error=.
 */
export async function parseAuthorizeRequest(ctx: Ctx, q: Record<string, unknown>): Promise<
  { ok: AuthorizeRequest } | { fatal: string } | { redirect: string }
> {
  const one = (k: string) => (typeof q[k] === 'string' ? (q[k] as string) : undefined);
  const clientId = one('client_id');
  const client = clientId ? await ctx.db.selectFrom('oauth_clients').selectAll().where('id', '=', clientId).executeTakeFirst() : undefined;
  if (!client) return { fatal: 'Unknown client. Ask the app to register again (its saved registration may be from another server).' };
  const uris = JSON.parse(client.redirect_uris) as string[];
  const given = one('redirect_uri');
  const redirectUri = given ? uris.find((r) => redirectMatches(r, given)) && given : uris.length === 1 ? uris[0] : undefined;
  if (!redirectUri) return { fatal: 'This redirect address is not registered for the client.' };
  const state = one('state') ?? null;
  const back = (error: string, description: string) => ({ redirect: callbackUrl(ctx, redirectUri, { error, error_description: description, state }) });
  if (state !== null && state.length > 1000) return back('invalid_request', 'state is too long');
  if (one('response_type') !== 'code') return back('unsupported_response_type', 'response_type must be code');
  const challenge = one('code_challenge');
  if (!challenge || !CHALLENGE.test(challenge) || one('code_challenge_method') !== 'S256') return back('invalid_request', 'PKCE is required: code_challenge with code_challenge_method=S256');
  const resource = one('resource');
  if (resource !== undefined && resource.replace(/\/+$/, '') !== resourceUrl(ctx) && resource.replace(/\/+$/, '') !== ctx.config.appUrl) return back('invalid_target', `resource must be ${resourceUrl(ctx)}`);
  const scopes = (one('scope') ?? '').split(/\s+/).filter(Boolean);
  if (scopes.some((s) => s !== 'read' && s !== 'write')) return back('invalid_scope', 'scopes: read, write');
  return { ok: { clientId: client.id, clientName: client.name, redirectUri, challenge, state, scope: scopes.length && !scopes.includes('write') ? 'read' : 'write' } };
}

export function callbackUrl(ctx: Ctx, redirectUri: string, params: Record<string, string | null>): string {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v !== null) u.searchParams.set(k, v);
  u.searchParams.set('iss', ctx.config.appUrl); // RFC 9207: the client can check who answered
  return u.toString();
}

/** The signed-in user approved (session only, never a token): a one-time code bound to the PKCE challenge. */
export async function approveAuthorization(ctx: Ctx, actor: Actor, req: AuthorizeRequest, scope: 'read' | 'write'): Promise<string> {
  if (actor.tokenId) throw new OAuthError('access_denied', 'tokens cannot authorize clients', 403);
  const u = await ctx.db.selectFrom('users').select(['status', 'can_create_tokens', 'kind']).where('id', '=', actor.userId).executeTakeFirst();
  if (u?.status !== 'active' || Number(u.can_create_tokens) !== 1) throw new OAuthError('access_denied', 'API tokens are turned off for your account', 403);
  const code = random();
  await ctx.db.insertInto('oauth_codes').values({
    code_hash: hash(code), client_id: req.clientId, user_id: actor.userId, redirect_uri: req.redirectUri, challenge: req.challenge,
    scope, expires_at: new Date(Date.now() + CODE_TTL_MS).toISOString(), used_at: null,
  }).execute();
  return callbackUrl(ctx, req.redirectUri, { code, state: req.state });
}

// ── Token endpoint ───────────────────────────────────────────────────────────

type TokenResponse = { access_token: string; token_type: 'Bearer'; expires_in: number; refresh_token: string; scope: string };

async function issue(ctx: Ctx, p: { clientId: string; userId: string; scope: 'read' | 'write'; familyId: string }): Promise<TokenResponse> {
  return ctx.db.transaction().execute(async (trx) => {
    // Still allowed? (deactivated, or tokens turned off, since the sign-in)
    const u = await trx.selectFrom('users').select(['status', 'can_create_tokens']).where('id', '=', p.userId).executeTakeFirst();
    if (u?.status !== 'active' || Number(u.can_create_tokens) !== 1) throw new OAuthError('invalid_grant', 'this account can no longer use API tokens');
    const client = await trx.selectFrom('oauth_clients').select('name').where('id', '=', p.clientId).executeTakeFirst();
    if (!client) throw new OAuthError('invalid_client', 'unknown client');
    const now = new Date();
    const access = await insertApiToken(ctx, trx, { userId: p.userId }, p.userId, {
      name: `MCP: ${client.name}`, scope: p.scope, expiresAt: new Date(now.getTime() + ACCESS_TTL_S * 1000).toISOString(),
    });
    const refresh = `agrt_${random()}`;
    await trx.insertInto('oauth_refresh').values({
      token_hash: hash(refresh), family_id: p.familyId, client_id: p.clientId, user_id: p.userId, api_token_id: access.id, scope: p.scope,
      created_at: now.toISOString(), expires_at: new Date(now.getTime() + REFRESH_TTL_MS).toISOString(), used_at: null, revoked_at: null,
    }).execute();
    await trx.updateTable('oauth_clients').set({ last_used_at: now.toISOString() }).where('id', '=', p.clientId).execute();
    return { access_token: access.token, token_type: 'Bearer', expires_in: ACCESS_TTL_S, refresh_token: refresh, scope: p.scope };
  });
}

const str = (f: Record<string, unknown>, k: string) => (typeof f[k] === 'string' ? (f[k] as string) : '');

export async function tokenRequest(ctx: Ctx, form: Record<string, unknown>): Promise<TokenResponse> {
  const grant = str(form, 'grant_type');
  const clientId = str(form, 'client_id');
  if (grant === 'authorization_code') {
    const code = str(form, 'code');
    const verifier = str(form, 'code_verifier');
    if (!code || !VERIFIER.test(verifier)) throw new OAuthError('invalid_request', 'code and code_verifier (43-128 characters) are required');
    // Burn first, check after: a wrong verifier can't be retried (RFC 6749 §4.1.2: codes are single-use).
    const now = new Date().toISOString();
    const row = await ctx.db.updateTable('oauth_codes').set({ used_at: now }).where('code_hash', '=', hash(code)).where('used_at', 'is', null).where('expires_at', '>', now)
      .returning(['client_id', 'user_id', 'redirect_uri', 'challenge', 'scope']).executeTakeFirst();
    const bad = () => new OAuthError('invalid_grant', 'invalid, expired or already used code');
    if (!row) throw bad();
    if (row.client_id !== clientId) throw bad();
    const given = str(form, 'redirect_uri');
    if (given && given !== row.redirect_uri) throw bad();
    const expected = Buffer.from(row.challenge);
    const actual = Buffer.from(crypto.createHash('sha256').update(verifier).digest('base64url'));
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) throw bad();
    return issue(ctx, { clientId, userId: row.user_id, scope: row.scope, familyId: crypto.randomUUID() });
  }
  if (grant === 'refresh_token') {
    const token = str(form, 'refresh_token');
    const bad = () => new OAuthError('invalid_grant', 'invalid, expired or revoked refresh token');
    if (!token.startsWith('agrt_')) throw bad();
    const row = await ctx.db.selectFrom('oauth_refresh').selectAll().where('token_hash', '=', hash(token)).executeTakeFirst();
    if (!row || row.client_id !== clientId) throw bad();
    const now = new Date().toISOString();
    const spend = await ctx.db.updateTable('oauth_refresh').set({ used_at: now }).where('token_hash', '=', row.token_hash).where('used_at', 'is', null).executeTakeFirst();
    if (Number(spend.numUpdatedRows) !== 1) {
      // A spent refresh token came back: someone has a copy. Kill the whole sign-in (OAuth 2.1 §4.3.1).
      await revokeFamily(ctx, row.family_id);
      await recordAudit(ctx, { actor: SYSTEM, action: 'token.refresh_reused', targetType: 'oauth_client', targetId: row.client_id, metadata: { userId: row.user_id } });
      throw bad();
    }
    if (row.revoked_at || row.expires_at <= now) throw bad();
    // The user revoked this sign-in's access token under API tokens (or turned tokens off): the family ends here.
    const access = await ctx.db.selectFrom('api_tokens').select('revoked_at').where('id', '=', row.api_token_id).executeTakeFirst();
    if (!access || access.revoked_at) {
      await revokeFamily(ctx, row.family_id);
      throw bad();
    }
    const scope = str(form, 'scope');
    if (scope && !(scope === row.scope || (scope === 'read' && row.scope === 'write'))) throw new OAuthError('invalid_scope', 'a refresh can only keep or narrow the scope');
    return issue(ctx, { clientId, userId: row.user_id, scope: (scope || row.scope) as 'read' | 'write', familyId: row.family_id });
  }
  throw new OAuthError('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token');
}

async function revokeFamily(ctx: Ctx, familyId: string): Promise<void> {
  const now = new Date().toISOString();
  const rows = await ctx.db.selectFrom('oauth_refresh').select('api_token_id').where('family_id', '=', familyId).execute();
  await ctx.db.updateTable('oauth_refresh').set({ revoked_at: now }).where('family_id', '=', familyId).where('revoked_at', 'is', null).execute();
  if (rows.length) await ctx.db.updateTable('api_tokens').set({ revoked_at: now }).where('id', 'in', rows.map((r) => r.api_token_id)).where('revoked_at', 'is', null).execute();
}

/** GC: spent/expired codes, dead refresh tokens, and clients nobody signed in with for 30 days. */
export async function pruneOauth(ctx: Ctx, now = Date.now()): Promise<void> {
  const iso = (ms: number) => new Date(ms).toISOString();
  await ctx.db.deleteFrom('oauth_codes').where('expires_at', '<', iso(now - 86_400_000)).execute();
  await ctx.db.deleteFrom('oauth_refresh').where('expires_at', '<', iso(now - 86_400_000)).execute();
  await ctx.db.deleteFrom('oauth_clients')
    .where((eb) => eb.or([eb('last_used_at', '<', iso(now - REFRESH_TTL_MS)), eb.and([eb('last_used_at', 'is', null), eb('created_at', '<', iso(now - 86_400_000))])]))
    .where((eb) => eb.not(eb.exists(eb.selectFrom('oauth_refresh').select('token_hash').whereRef('oauth_refresh.client_id', '=', 'oauth_clients.id').where('oauth_refresh.revoked_at', 'is', null))))
    .execute();
}
