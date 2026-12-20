import crypto from 'node:crypto';
import type { Ctx } from '@/domain/ctx';
import { SYSTEM, type Actor } from '@/domain/ctx';
import type { Transaction } from 'kysely';
import type { DB } from '@/db/types';
import { recordAudit } from '@/domain/audit';
import { insertApiToken } from './tokens';
import { claimRow, startsWith } from '@/db/portable';

/** Names of the access tokens an OAuth sign-in mints (`MCP: <client>`): GC drops the dead ones by this prefix. */
const MCP_TOKEN_PREFIX = 'MCP: ';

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

const BANNED_SCHEMES = new Set(['javascript:', 'data:', 'file:', 'vbscript:', 'about:', 'blob:', 'ws:', 'wss:', 'ftp:', 'mailto:', 'tel:', 'search-ms:', 'search:', 'ms-msdt:', 'ms-officecmd:', 'ms-settings:', 'shell:']);
const BIDI = /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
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
  if (BANNED_SCHEMES.has(u.protocol) || u.protocol.startsWith('ms-') || !/^[a-z][a-z0-9+.-]*:$/.test(u.protocol)) throw new OAuthError('invalid_redirect_uri', `scheme ${u.protocol} is not allowed`);
  return raw;
}

export async function registerClient(ctx: Ctx, body: Record<string, unknown>) {
  if (!Array.isArray(body.redirect_uris) || !body.redirect_uris.length || body.redirect_uris.length > 10) {
    throw new OAuthError('invalid_redirect_uri', 'redirect_uris: 1 to 10 URLs');
  }
  const uris = body.redirect_uris.map(checkRedirectUri);
  // Public clients only (PKCE); a request for client_secret_* is overridden to "none" (RFC 7591 §3.2.1), not refused.
  for (const [k, allowed] of [['grant_types', ['authorization_code', 'refresh_token']], ['response_types', ['code']]] as const) {
    const v = body[k];
    if (v !== undefined && (!Array.isArray(v) || v.some((x) => !(allowed as readonly string[]).includes(x)))) throw new OAuthError('invalid_client_metadata', `${k}: only ${allowed.join(', ')}`);
  }
  const name = typeof body.client_name === 'string' ? body.client_name.replace(BIDI, '').trim().slice(0, 100) : '';
  const { n } = await ctx.db.selectFrom('oauth_clients').select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow();
  if (Number(n) >= MAX_CLIENTS) {
    // Full: make room by dropping the oldest clients nobody ever signed in with, instead of locking everyone out.
    const old = await ctx.db.selectFrom('oauth_clients').select('id').where('last_used_at', 'is', null).orderBy('created_at').limit(500).execute();
    if (!old.length) throw new OAuthError('temporarily_unavailable', 'too many registered clients; try again later', 503);
    await ctx.db.deleteFrom('oauth_clients').where('id', 'in', old.map((c) => c.id)).execute();
  }
  const id = `mcp_${random(16)}`;
  const now = new Date();
  await ctx.db.insertInto('oauth_clients').values({ id, name: name || 'MCP client', redirect_uris: JSON.stringify(uris), created_at: now.toISOString(), last_used_at: null }).execute();
  // Unauthenticated: keep the audit row small (the URIs are in oauth_clients while the client exists).
  await recordAudit(ctx, { actor: SYSTEM, action: 'token.oauth_client_registered', targetType: 'oauth_client', targetId: id, metadata: { name: (name || 'MCP client').slice(0, 60), redirects: uris.length } });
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
      && a.pathname === b.pathname && a.search === b.search && !b.hash && !b.username && !b.password;
  } catch {
    return false;
  }
}

// ── Authorization ────────────────────────────────────────────────────────────

export type AuthorizeRequest = {
  clientId: string; clientName: string; redirectUri: string; challenge: string; state: string | null; scope: 'read' | 'write';
  /** A native app's own scheme (cursor://…): the page says which app it opens. null for http(s). */
  appScheme: string | null;
};

/**
 * Validates /oauth/authorize. Every problem is shown on our page, never sent to the client's redirect URI:
 * clients register themselves, so an automatic redirect would make us an open redirector (RFC 9700 §4.11.2).
 * The browser only goes to the redirect URI after the user clicked Cancel or Connect.
 */
export async function parseAuthorizeRequest(ctx: Ctx, q: Record<string, unknown>): Promise<{ ok: AuthorizeRequest } | { fatal: string }> {
  const one = (k: string) => (typeof q[k] === 'string' ? (q[k] as string) : undefined);
  const clientId = one('client_id');
  const client = clientId ? await ctx.db.selectFrom('oauth_clients').selectAll().where('id', '=', clientId).executeTakeFirst() : undefined;
  if (!client) return { fatal: 'Unknown client. Ask the app to register again (its saved registration may be from another server).' };
  const uris = JSON.parse(client.redirect_uris) as string[];
  const given = one('redirect_uri');
  const redirectUri = given ? uris.find((r) => redirectMatches(r, given)) && given : uris.length === 1 ? uris[0] : undefined;
  if (!redirectUri) return { fatal: 'This redirect address is not registered for the client.' };
  const fatal = (m: string) => ({ fatal: `The app sent an invalid sign-in request: ${m}.` });
  const state = one('state') ?? null;
  if (state !== null && state.length > 1000) return fatal('state is too long');
  if (one('response_type') !== 'code') return fatal('response_type must be code');
  const challenge = one('code_challenge');
  if (!challenge || !CHALLENGE.test(challenge) || one('code_challenge_method') !== 'S256') return fatal('PKCE (code_challenge with S256) is required');
  const resource = one('resource');
  if (resource !== undefined && !validResource(ctx, resource)) return fatal(`resource must be ${resourceUrl(ctx)}`);
  const scopes = (one('scope') ?? '').split(/\s+/).filter(Boolean);
  if (scopes.some((x) => x !== 'read' && x !== 'write')) return fatal('scopes are read and write');
  const proto = new URL(redirectUri).protocol;
  return { ok: {
    clientId: client.id, clientName: client.name, redirectUri, challenge, state, scope: scopes.length && !scopes.includes('write') ? 'read' : 'write',
    appScheme: proto === 'http:' || proto === 'https:' ? null : proto.slice(0, -1),
  } };
}

const validResource = (ctx: Ctx, r: string) => [resourceUrl(ctx), ctx.config.appUrl].includes(r.replace(/\/+$/, ''));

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
  if (u?.status !== 'active' || u.kind !== 'person' || Number(u.can_create_tokens) !== 1) throw new OAuthError('access_denied', 'API tokens are turned off for your account', 403);
  const code = random();
  await ctx.db.insertInto('oauth_codes').values({
    code_hash: hash(code), client_id: req.clientId, user_id: actor.userId, redirect_uri: req.redirectUri, challenge: req.challenge,
    scope: req.scope === 'read' ? 'read' : scope, // never more than the client asked for
    expires_at: new Date(Date.now() + CODE_TTL_MS).toISOString(), used_at: null,
  }).execute();
  return callbackUrl(ctx, req.redirectUri, { code, state: req.state });
}

// ── Token endpoint ───────────────────────────────────────────────────────────

type TokenResponse = { access_token: string; token_type: 'Bearer'; expires_in: number; refresh_token: string; scope: string };

/** New access + refresh token in the caller's transaction (which holds the family row lock). */
async function issue(ctx: Ctx, trx: Transaction<DB>, p: { clientId: string; userId: string; scope: 'read' | 'write'; familyId: string; previousAccessId?: string }): Promise<TokenResponse> {
  // Still allowed? (deactivated, or tokens turned off, since the sign-in)
  const u = await trx.selectFrom('users').select(['status', 'can_create_tokens', 'kind']).where('id', '=', p.userId).executeTakeFirst();
  if (u?.status !== 'active' || u.kind !== 'person' || Number(u.can_create_tokens) !== 1) throw new OAuthError('invalid_grant', 'this account can no longer use API tokens');
  const client = await trx.selectFrom('oauth_clients').select('name').where('id', '=', p.clientId).executeTakeFirst();
  if (!client) throw new OAuthError('invalid_client', 'unknown client', 401);
  const now = new Date();
  const access = await insertApiToken(ctx, trx, { userId: p.userId }, p.userId, {
    name: `${MCP_TOKEN_PREFIX}${client.name}`, scope: p.scope, expiresAt: new Date(now.getTime() + ACCESS_TTL_S * 1000).toISOString(),
  });
  // One live access token per sign-in: the one listed under API tokens is the one whose revocation disconnects.
  if (p.previousAccessId) await trx.updateTable('api_tokens').set({ revoked_at: now.toISOString() }).where('id', '=', p.previousAccessId).where('revoked_at', 'is', null).execute();
  const refresh = `agrt_${random()}`;
  await trx.insertInto('oauth_refresh').values({
    token_hash: hash(refresh), family_id: p.familyId, client_id: p.clientId, user_id: p.userId, api_token_id: access.id, scope: p.scope,
    created_at: now.toISOString(), expires_at: new Date(now.getTime() + REFRESH_TTL_MS).toISOString(), used_at: null, revoked_at: null,
  }).execute();
  await trx.updateTable('oauth_clients').set({ last_used_at: now.toISOString() }).where('id', '=', p.clientId).execute();
  return { access_token: access.token, token_type: 'Bearer', expires_in: ACCESS_TTL_S, refresh_token: refresh, scope: p.scope };
}

const str = (f: Record<string, unknown>, k: string) => (typeof f[k] === 'string' ? (f[k] as string) : '');

export async function tokenRequest(ctx: Ctx, form: Record<string, unknown>): Promise<TokenResponse> {
  const grant = str(form, 'grant_type');
  const clientId = str(form, 'client_id');
  const resource = str(form, 'resource');
  if (resource && !validResource(ctx, resource)) throw new OAuthError('invalid_target', `resource must be ${resourceUrl(ctx)}`);
  if (grant === 'authorization_code') {
    const code = str(form, 'code');
    const verifier = str(form, 'code_verifier');
    if (!code || !VERIFIER.test(verifier)) throw new OAuthError('invalid_request', 'code and code_verifier (43-128 characters) are required');
    const bad = () => new OAuthError('invalid_grant', 'invalid, expired or already used code');
    // Burn first, check after: a wrong verifier can't be retried (codes are single-use).
    const now = new Date().toISOString();
    const row = await claimRow(
      () => ctx.db.selectFrom('oauth_codes').select(['client_id', 'user_id', 'redirect_uri', 'challenge', 'scope'])
        .where('code_hash', '=', hash(code)).where('used_at', 'is', null).where('expires_at', '>', now).executeTakeFirst(),
      () => ctx.db.updateTable('oauth_codes').set({ used_at: now }).where('code_hash', '=', hash(code)).where('used_at', 'is', null).where('expires_at', '>', now).executeTakeFirst(),
    );
    if (!row) {
      // A code that already bought tokens came back: someone else has it. Revoke what it bought (OAuth 2.1 §4.1.3).
      const spent = await ctx.db.selectFrom('oauth_codes').select('family_id').where('code_hash', '=', hash(code)).executeTakeFirst();
      if (spent?.family_id) await revokeFamily(ctx, spent.family_id);
      throw bad();
    }
    if (row.client_id !== clientId) throw bad();
    const given = str(form, 'redirect_uri');
    if (given && given !== row.redirect_uri) throw bad();
    const expected = Buffer.from(row.challenge);
    const actual = Buffer.from(crypto.createHash('sha256').update(verifier).digest('base64url'));
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) throw bad();
    const familyId = crypto.randomUUID();
    return ctx.db.transaction().execute(async (trx) => {
      await trx.insertInto('oauth_families').values({ id: familyId, client_id: clientId, user_id: row.user_id, created_at: now, revoked_at: null }).execute();
      await trx.updateTable('oauth_codes').set({ family_id: familyId }).where('code_hash', '=', hash(code)).execute();
      return issue(ctx, trx, { clientId, userId: row.user_id, scope: row.scope, familyId });
    });
  }
  if (grant === 'refresh_token') {
    const token = str(form, 'refresh_token');
    const bad = () => new OAuthError('invalid_grant', 'invalid, expired or revoked refresh token');
    if (!token.startsWith('agrt_')) throw bad();
    const row = await ctx.db.selectFrom('oauth_refresh').selectAll().where('token_hash', '=', hash(token)).executeTakeFirst();
    if (!row || row.client_id !== clientId) throw bad();
    const scope = str(form, 'scope');
    if (scope && !(scope === row.scope || (scope === 'read' && row.scope === 'write'))) throw new OAuthError('invalid_scope', 'a refresh can only keep or narrow the scope');
    // Spend + checks + issue in ONE transaction under the family row lock: a concurrent refresh or revocation of the
    // same sign-in waits here, so a racing winner can't keep tokens issued after the family was revoked.
    const outcome = await ctx.db.transaction().execute(async (trx) => {
      const live = await trx.updateTable('oauth_families').set((eb) => ({ id: eb.ref('id') })).where('id', '=', row.family_id).where('revoked_at', 'is', null).executeTakeFirst();
      if (Number(live.numUpdatedRows) !== 1) return 'dead' as const;
      const now = new Date().toISOString();
      const spend = await trx.updateTable('oauth_refresh').set({ used_at: now }).where('token_hash', '=', row.token_hash).where('used_at', 'is', null).executeTakeFirst();
      if (Number(spend.numUpdatedRows) !== 1) return 'reused' as const;
      if (row.revoked_at || row.expires_at <= now) return 'dead' as const;
      // The user revoked this sign-in's access token under API tokens (or turned tokens off): the family ends here.
      const access = await trx.selectFrom('api_tokens').select('revoked_at').where('id', '=', row.api_token_id).executeTakeFirst();
      if (!access || access.revoked_at) return 'dead' as const;
      return issue(ctx, trx, { clientId, userId: row.user_id, scope: (scope || row.scope) as 'read' | 'write', familyId: row.family_id, previousAccessId: row.api_token_id });
    });
    if (outcome === 'reused') {
      // A spent refresh token came back: someone has a copy. Kill the whole sign-in (OAuth 2.1 §4.3.1).
      await revokeFamily(ctx, row.family_id);
      await recordAudit(ctx, { actor: SYSTEM, action: 'token.refresh_reused', targetType: 'oauth_client', targetId: row.client_id, metadata: { userId: row.user_id } });
      throw bad();
    }
    if (outcome === 'dead') {
      await revokeFamily(ctx, row.family_id);
      throw bad();
    }
    return outcome;
  }
  throw new OAuthError('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token');
}

/** Ends a sign-in: the family row first (under its lock, so in-flight refreshes see it), then its refresh and access tokens. */
export async function revokeFamily(ctx: Ctx, familyId: string): Promise<void> {
  await ctx.db.transaction().execute(async (trx) => {
    const now = new Date().toISOString();
    await trx.updateTable('oauth_families').set({ revoked_at: now }).where('id', '=', familyId).where('revoked_at', 'is', null).execute();
    const rows = await trx.selectFrom('oauth_refresh').select('api_token_id').where('family_id', '=', familyId).execute();
    await trx.updateTable('oauth_refresh').set({ revoked_at: now }).where('family_id', '=', familyId).where('revoked_at', 'is', null).execute();
    if (rows.length) await trx.updateTable('api_tokens').set({ revoked_at: now }).where('id', 'in', rows.map((r) => r.api_token_id)).where('revoked_at', 'is', null).execute();
  });
}

/** GC: spent/expired codes, dead refresh tokens, and clients nobody signed in with for 30 days. */
export async function pruneOauth(ctx: Ctx, now = Date.now()): Promise<void> {
  const iso = (ms: number) => new Date(ms).toISOString();
  await ctx.db.deleteFrom('oauth_codes').where('expires_at', '<', iso(now - 86_400_000)).execute();
  await ctx.db.deleteFrom('oauth_refresh').where('expires_at', '<', iso(now - 86_400_000)).execute();
  await ctx.db.deleteFrom('oauth_families').where((eb) => eb.not(eb.exists(eb.selectFrom('oauth_refresh').select('token_hash').whereRef('oauth_refresh.family_id', '=', 'oauth_families.id'))))
    .where('created_at', '<', iso(now - 86_400_000)).execute();
  // Hourly MCP access tokens: drop the dead ones after a week so the token list (and table) stays short.
  await ctx.db.deleteFrom('api_tokens').where((eb) => startsWith(eb.ref('name'), MCP_TOKEN_PREFIX)).where('expires_at', '<', iso(now - 7 * 86_400_000)).execute();
  await ctx.db.deleteFrom('oauth_clients')
    .where((eb) => eb.or([eb('last_used_at', '<', iso(now - REFRESH_TTL_MS)), eb.and([eb('last_used_at', 'is', null), eb('created_at', '<', iso(now - 86_400_000))])]))
    .where((eb) => eb.not(eb.exists(eb.selectFrom('oauth_refresh').select('token_hash').whereRef('oauth_refresh.client_id', '=', 'oauth_clients.id').where('oauth_refresh.revoked_at', 'is', null))))
    .execute();
}
