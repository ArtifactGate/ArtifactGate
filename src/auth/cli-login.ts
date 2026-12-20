import crypto from 'node:crypto';
import type { Actor, Ctx } from '@/domain/ctx';
import { Forbidden, InvalidInput } from '@/domain/errors';
import { canCreateTokens, insertApiToken } from './tokens';
import { claimRow } from '@/db/portable';

/**
 * `ag login` (browser sign-in for the CLI): a loopback redirect with PKCE, like a native OAuth app.
 * 1. The CLI listens on 127.0.0.1:<port>, opens /cli/login?port&state&challenge&name in the browser.
 * 2. The signed-in user approves → `approveCliLogin` stores sha256(code) bound to the challenge (2 min, single use)
 *    and the browser is sent to http://127.0.0.1:<port>/callback?code&state.
 * 3. The CLI posts {code, verifier} to /api/cli/token → `exchangeCliLogin` mints a personal API token.
 * Only the process that made the challenge holds the verifier, so a code seen elsewhere (history, logs) is useless.
 */
const CODE_TTL_MS = 2 * 60_000;
const TOKEN_TTL_DAYS = 90;
export const CHALLENGE = /^[A-Za-z0-9_-]{43}$/; // base64url(sha256(verifier)), unpadded
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/; // RFC 7636
const sha256hex = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export function cliLoginName(name: string | null | undefined): string {
  const n = (name ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60);
  return `ag CLI${n ? ` (${n})` : ''}`;
}

/** `scope` = what `ag login --scope` asked for: the approval can narrow it, never widen it. */
export type CliLoginParams = { port: number; state: string; challenge: string; name: string; scope: 'read' | 'write' };

/** The query of /cli/login (untrusted). null = not a well-formed login request. */
export function parseCliLoginParams(q: Record<string, unknown>): CliLoginParams | null {
  const one = (v: unknown) => (typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : '');
  const port = Number(one(q.port));
  const state = one(q.state);
  const challenge = one(q.challenge);
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !/^[A-Za-z0-9_-]{16,128}$/.test(state) || !CHALLENGE.test(challenge)) return null;
  return { port, state, challenge, name: one(q.name).slice(0, 200), scope: one(q.scope) === 'read' ? 'read' : 'write' };
}

/**
 * Short code shown both by `ag login` in the terminal and on the approval page, so the person can see the page
 * belongs to the login they started (a link someone else made shows a code their terminal never printed).
 * The CLI derives it the same way (cli/ag.mjs).
 */
export function cliConfirmCode(state: string): string {
  const h = crypto.createHash('sha256').update(`ag-login:${state}`).digest('hex').slice(0, 8).toUpperCase();
  return `${h.slice(0, 4)}-${h.slice(4)}`;
}

/** Errors the approval page shows: fixed texts by code, never text from the URL. */
export const CLI_LOGIN_ERRORS: Record<string, string> = {
  tokens_off: 'API tokens are turned off for your account. Ask an instance admin.',
  invalid: 'This login request is not valid any more. Run ag login again.',
};

/** Where the browser goes back to: always the loopback address, never a host from the request. */
export function cliCallbackUrl(p: CliLoginParams, result: { code: string } | { error: string }): string {
  const u = new URL(`http://127.0.0.1:${p.port}/callback`);
  u.searchParams.set('state', p.state);
  if ('code' in result) u.searchParams.set('code', result.code);
  else u.searchParams.set('error', result.error);
  return u.toString();
}

/** The signed-in user (session only) approves; returns the one-time code for the loopback redirect. */
export async function approveCliLogin(ctx: Ctx, actor: Actor, input: { challenge: string; name: string; scope: string; requested?: 'read' | 'write' }): Promise<string> {
  if (actor.tokenId) throw new Forbidden('tokens cannot sign in the CLI');
  if (!CHALLENGE.test(input.challenge)) throw new InvalidInput('malformed login request (challenge)', 'challenge');
  if (input.scope !== 'read' && input.scope !== 'write') throw new InvalidInput('scope must be read or write', 'scope');
  if (!(await canCreateTokens(ctx, actor.userId))) throw new Forbidden('API tokens are turned off for your account');
  const code = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  await ctx.db.insertInto('cli_logins').values({
    code_hash: sha256hex(code), user_id: actor.userId, challenge: input.challenge, name: cliLoginName(input.name), scope: input.requested === 'read' ? 'read' : input.scope,
    created_at: new Date(now).toISOString(), expires_at: new Date(now + CODE_TTL_MS).toISOString(), used_at: null,
  }).execute();
  return code;
}

/** Trades a code + PKCE verifier for a new API token. The code is burned on the first try, right or wrong. */
export async function exchangeCliLogin(ctx: Ctx, input: { code: unknown; verifier: unknown }): Promise<{ token: string; name: string; scope: string; expiresAt: string }> {
  const bad = () => new InvalidInput('invalid or expired login code: run ag login again', 'code');
  if (typeof input.code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(input.code)) throw bad();
  if (typeof input.verifier !== 'string' || !VERIFIER.test(input.verifier)) throw bad();
  const verifier = input.verifier;
  const codeHash = sha256hex(input.code);
  // Burn the code in its own committed statement first, so a wrong verifier can't be retried (a rollback would undo it).
  const now = new Date().toISOString();
  const row = await claimRow(
    () => ctx.db.selectFrom('cli_logins').select(['user_id', 'challenge', 'name', 'scope'])
      .where('code_hash', '=', codeHash).where('used_at', 'is', null).where('expires_at', '>', now).executeTakeFirst(),
    () => ctx.db.updateTable('cli_logins').set({ used_at: now })
      .where('code_hash', '=', codeHash).where('used_at', 'is', null).where('expires_at', '>', now).executeTakeFirst(),
  );
  if (!row) throw bad();
  const expected = Buffer.from(row.challenge);
  const actual = Buffer.from(crypto.createHash('sha256').update(verifier).digest('base64url'));
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) throw bad();
  return ctx.db.transaction().execute(async (trx) => {
    // Same transaction (SQLite has one connection): still active, still allowed to hold tokens.
    const u = await trx.selectFrom('users').select(['status', 'can_create_tokens']).where('id', '=', row.user_id).executeTakeFirst();
    if (u?.status !== 'active' || Number(u.can_create_tokens) !== 1) throw bad();
    const expiresAt = new Date(Date.now() + TOKEN_TTL_DAYS * 86_400_000).toISOString();
    const { token } = await insertApiToken(ctx, trx, { userId: row.user_id }, row.user_id, { name: row.name, scope: row.scope as 'read' | 'write', expiresAt });
    return { token, name: row.name, scope: row.scope, expiresAt };
  });
}
