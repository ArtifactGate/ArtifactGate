import crypto from 'node:crypto';
import * as client from 'openid-client';
import { getIdpWithSecret, listIdps } from '@/auth/idps';
import { jwksByIssuer } from '@/auth/jwks-cache';
import { cookieHeader } from '@/auth/sessions';
import type { Ctx } from '@/domain/ctx';
import { claimRow } from '@/db/portable';

export type LoginFailure = 'expired' | 'denied' | 'provider';
export class LoginError extends Error {
  constructor(readonly reason: LoginFailure) {
    super(`login failed: ${reason}`);
    this.name = 'LoginError';
  }
}

export const LOGIN_COOKIE = 'ag_login';
const ATTEMPT_TTL_MS = 10 * 60e3;
const DISCOVERY_TTL_MS = 3600e3;
const CALLBACK_PATH = '/auth/callback';

/** `hd` = Google Workspace domain of the account (absent for consumer Google accounts). */
export type LoginClaims = { iss: string; sub: string; email?: string; emailVerified: boolean; name?: string; hd?: string };

/** Same-origin relative path only (open-redirect guard); anything else → "/". */
export function safeReturnTo(v: string | null): string {
  // Control chars: browsers strip tab/newline, so "/\t/evil.com" would become "//evil.com".
  if (!v || !v.startsWith('/') || v.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(v)) return '/';
  return v;
}

const fail = (ctx: Ctx, reason: LoginFailure, msg: string, fields: Record<string, unknown> = {}) => {
  ctx.log.warn({ reason, ...fields }, `oidc login failed: ${msg}`);
  return new LoginError(reason);
};
const errInfo = (e: unknown) => ({ err: JSON.stringify(e instanceof Error ? e.message : String(e)), code: JSON.stringify((e as { code?: unknown })?.code) });

// Same rule as idps.ts normalizeIssuer: plain http only for a local dev/test issuer.
const isLocal = (issuer: string) => ['localhost', '127.0.0.1'].includes(new URL(issuer).hostname);

// Provider metadata per issuer, per process, for an hour. Failed lookups are not cached.
const discovered = new Map<string, { at: number; meta: Promise<client.ServerMetadata> }>();
function serverMetadata(issuer: string): Promise<client.ServerMetadata> {
  const hit = discovered.get(issuer);
  if (hit && Date.now() - hit.at < DISCOVERY_TTL_MS) return hit.meta;
  // Issuer passed exactly as stored: discovery checks it against the document's "issuer" verbatim.
  const meta = client.discovery(new URL(issuer), 'discovery', undefined, undefined, isLocal(issuer) ? { execute: [client.allowInsecureRequests] } : undefined)
    .then((c) => c.serverMetadata());
  discovered.set(issuer, { at: Date.now(), meta });
  meta.catch(() => { if (discovered.get(issuer)?.meta === meta) discovered.delete(issuer); });
  return meta;
}


/**
 * Startup warm-up (common-tech tech-standard/startup-warmup.md): fetch each enabled provider's metadata in the
 * background so the first sign-in after a start doesn't wait on discovery. Never throws and is never awaited at
 * startup; a failed lookup stays uncached, so the first real sign-in simply retries it.
 */
export async function warmDiscovery(ctx: Ctx): Promise<void> {
  try {
    const idps = await listIdps(ctx, { enabledOnly: true });
    await Promise.all(idps.map((i) => serverMetadata(i.issuer).catch((e) => {
      ctx.log.warn({ issuer: JSON.stringify(i.issuer), ...errInfo(e) }, 'oidc warm-up failed; the first sign-in retries');
    })));
  } catch (e) {
    ctx.log.warn(errInfo(e), 'oidc warm-up skipped');
  }
}

async function providerClient(ctx: Ctx, idpId: string) {
  const idp = await getIdpWithSecret(ctx, idpId);
  if (!idp?.enabled) throw fail(ctx, 'provider', 'unknown or disabled provider', { idpId: JSON.stringify(idpId) });
  let meta: client.ServerMetadata;
  try { meta = await serverMetadata(idp.issuer); } catch (e) {
    throw fail(ctx, 'provider', 'discovery failed', { idpId: JSON.stringify(idpId), issuer: JSON.stringify(idp.issuer), ...errInfo(e) });
  }
  // Empty secret = public client: PKCE only, no client authentication.
  const cfg = new client.Configuration(meta, idp.clientId, undefined, idp.clientSecret ? client.ClientSecretPost(idp.clientSecret) : client.None());
  if (isLocal(idp.issuer)) client.allowInsecureRequests(cfg);
  // Verify id_token signatures against the provider JWKS; openid-client skips this by default for token-endpoint responses.
  client.enableNonRepudiationChecks(cfg);
  const keys = jwksByIssuer.get(idp.issuer);
  if (keys) client.setJwksCache(cfg, keys);
  return { idp, cfg };
}

const redirectUri = (ctx: Ctx) => new URL(CALLBACK_PATH, ctx.config.appUrl).toString();

export async function beginLogin(ctx: Ctx, input: { idpId: string; returnTo: string | null; linkUserId?: string }): Promise<{ redirectUrl: string; attemptCookie: string }> {
  const { idp, cfg } = await providerClient(ctx, input.idpId);
  const codeVerifier = client.randomPKCECodeVerifier();
  const state = client.randomState();
  const nonce = client.randomNonce();
  const id = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  // Abandoned attempts are swept here; ISO-8601 text compares correctly on both dialects.
  await ctx.db.deleteFrom('login_attempts').where('created_at', '<', new Date(now - ATTEMPT_TTL_MS).toISOString()).execute();
  await ctx.db.insertInto('login_attempts').values({
    id, provider_id: idp.id, state, nonce, code_verifier: codeVerifier, return_to: safeReturnTo(input.returnTo),
    link_user_id: input.linkUserId ?? null, created_at: new Date(now).toISOString(),
  }).execute();
  const url = client.buildAuthorizationUrl(cfg, {
    redirect_uri: redirectUri(ctx), response_type: 'code', scope: 'openid email profile', state, nonce,
    code_challenge: await client.calculatePKCECodeChallenge(codeVerifier), code_challenge_method: 'S256',
  });
  return { redirectUrl: url.toString(), attemptCookie: cookieHeader(ctx.config, LOGIN_COOKIE, id, { maxAge: ATTEMPT_TTL_MS / 1000 }) };
}

export const clearLoginCookie = (ctx: Ctx) => cookieHeader(ctx.config, LOGIN_COOKIE, '', { maxAge: 0 });

export async function completeLogin(ctx: Ctx, input: { callbackUrl: URL; attemptId: string | undefined }): Promise<{
  idpId: string; claims: LoginClaims; returnTo: string; linkUserId?: string;
}> {
  if (!input.attemptId) throw fail(ctx, 'expired', 'no login attempt cookie');
  // Single use: the row is gone before anything else happens, whatever the outcome.
  const attemptId = input.attemptId;
  const a = await claimRow(
    () => ctx.db.selectFrom('login_attempts').selectAll().where('id', '=', attemptId).executeTakeFirst(),
    () => ctx.db.deleteFrom('login_attempts').where('id', '=', attemptId).executeTakeFirst(),
  );
  if (!a) throw fail(ctx, 'expired', 'unknown or reused login attempt');
  if (Date.now() - Date.parse(a.created_at) > ATTEMPT_TTL_MS) throw fail(ctx, 'expired', 'login attempt too old', { idpId: JSON.stringify(a.provider_id) });
  if (input.callbackUrl.searchParams.get('state') !== a.state) throw fail(ctx, 'denied', 'state mismatch', { idpId: JSON.stringify(a.provider_id) });

  const { idp, cfg } = await providerClient(ctx, a.provider_id);
  // Rebuild on APP_URL so the token request's redirect_uri equals the one we sent, even behind a proxy.
  const current = new URL(CALLBACK_PATH + input.callbackUrl.search, ctx.config.appUrl);
  let claims: client.IDToken | undefined;
  try {
    const tokens = await client.authorizationCodeGrant(cfg, current, {
      pkceCodeVerifier: a.code_verifier, expectedState: a.state, expectedNonce: a.nonce, idTokenExpected: true,
    });
    claims = tokens.claims();
    const keys = client.getJwksCache(cfg);
    if (keys) jwksByIssuer.set(idp.issuer, keys);
  } catch (e) {
    // TypeError = fetch/network failure reaching the provider; everything else is a rejected response or token.
    throw fail(ctx, e instanceof TypeError ? 'provider' : 'denied', 'code grant failed', { idpId: JSON.stringify(idp.id), ...errInfo(e) });
  }
  if (!claims) throw fail(ctx, 'denied', 'no id_token', { idpId: JSON.stringify(idp.id) });
  return {
    idpId: idp.id,
    claims: {
      iss: claims.iss, sub: claims.sub, emailVerified: claims.email_verified === true,
      ...(typeof claims.email === 'string' && { email: claims.email }),
      ...(typeof claims.name === 'string' && { name: claims.name }),
      ...(typeof claims.hd === 'string' && { hd: claims.hd }),
    },
    returnTo: safeReturnTo(a.return_to),
    ...(a.link_user_id && { linkUserId: a.link_user_id }),
  };
}
