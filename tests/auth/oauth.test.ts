import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import type { Ctx } from '@/domain/ctx';
import { approveAuthorization, parseAuthorizeRequest, pruneOauth } from '@/auth/oauth';
import { handleRegister, handleToken, ipBucket, resourceMetadataResponse, serverMetadataResponse } from '@/auth/oauth-http';
import { authenticateBearer, listApiTokens, revokeApiToken, setTokenPermission } from '@/auth/tokens';
import { handleMcp } from '@/mcp/http';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  await s.user('m');
  await s.user('root', { admin: true });
  await s.entity('acme', 'm');
  await s.member('acme', 'm');
});
afterEach(async () => cleanup());

const APP = 'http://localhost:3000';
const post = (handler: typeof handleToken, body: Record<string, unknown>, form = false) => handler(ctx, new Request(`${APP}/x`, {
  method: 'POST', headers: { 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json' },
  body: form ? new URLSearchParams(body as Record<string, string>).toString() : JSON.stringify(body),
}));
const register = async (body: Record<string, unknown> = { client_name: 'Claude Code', redirect_uris: ['http://127.0.0.1:5555/callback'] }) => post(handleRegister, body);
const pkce = () => {
  const verifier = crypto.randomBytes(32).toString('base64url');
  return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') };
};

async function signIn(scope = 'write', picked?: 'read' | 'write') {
  const client = await (await register()).json();
  const { verifier, challenge } = pkce();
  const parsed = await parseAuthorizeRequest(ctx, { client_id: client.client_id, redirect_uri: 'http://127.0.0.1:61234/callback', response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 'st-1', scope, resource: `${APP}/mcp` });
  if (!('ok' in parsed)) throw new Error(JSON.stringify(parsed));
  const back = new URL(await approveAuthorization(ctx, { userId: 'm' }, parsed.ok, picked ?? parsed.ok.scope));
  expect(back.origin + back.pathname).toBe('http://127.0.0.1:61234/callback'); // loopback: any port
  expect(back.searchParams.get('state')).toBe('st-1');
  expect(back.searchParams.get('iss')).toBe(APP);
  const code = back.searchParams.get('code')!;
  const res = await post(handleToken, { grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client.client_id, redirect_uri: 'http://127.0.0.1:61234/callback' }, true);
  return { client, code, verifier, res, body: await res.json() };
}

describe('discovery', () => {
  it('serves protected-resource and authorization-server metadata; /mcp 401 points at it', async () => {
    expect(await resourceMetadataResponse(ctx).json()).toMatchObject({ resource: `${APP}/mcp`, authorization_servers: [APP] });
    const as = await serverMetadataResponse(ctx).json();
    expect(as).toMatchObject({ issuer: APP, token_endpoint: `${APP}/oauth/token`, registration_endpoint: `${APP}/oauth/register`, code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'] });
    const r = await handleMcp(ctx, new Request(`${APP}/mcp`, { method: 'POST', body: '{}' }));
    expect(r.status).toBe(401);
    expect(r.headers.get('www-authenticate')).toContain(`resource_metadata="${APP}/.well-known/oauth-protected-resource/mcp"`);
  });
});

describe('registration', () => {
  it('a full client table evicts the oldest never-used clients instead of locking everyone out; IPv6 is limited per /64', async () => {
    const now = Date.now();
    const rows = Array.from({ length: 10_000 }, (_, i) => ({ id: `old_${i}`, name: 'x', redirect_uris: '["https://a.example.com/cb"]', created_at: new Date(now - 86_400_000 + i).toISOString(), last_used_at: null }));
    for (let i = 0; i < rows.length; i += 500) await ctx.db.insertInto('oauth_clients').values(rows.slice(i, i + 500)).execute();
    expect((await register()).status).toBe(201);
    expect(await ctx.db.selectFrom('oauth_clients').select('id').where('id', '=', 'old_0').executeTakeFirst()).toBeUndefined();
    expect(ipBucket('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe(ipBucket('2001:db8:1:2:1:2:3:4'));
    expect(ipBucket('203.0.113.7')).toBe('203.0.113.7');
  });

  it('a chunked body (no content-length) is cut off at 16 KB, not buffered whole', async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({ pull(c) { pulled++; c.enqueue(new Uint8Array(8 * 1024).fill(32)); } }); // endless
    const r = await handleRegister(ctx, new Request(`${APP}/x`, { method: 'POST', headers: { 'content-type': 'application/json' }, body, duplex: 'half' } as RequestInit));
    expect(r.status).toBe(400);
    expect(pulled).toBeLessThan(10);
  });

  it('accepts https, loopback http and private schemes; refuses the rest', async () => {
    const ok = await register({ redirect_uris: ['https://app.example.com/cb', 'http://localhost/cb', 'cursor://anysphere.cursor-retrieval/oauth'] });
    expect(ok.status).toBe(201);
    expect(await ok.json()).toMatchObject({ client_name: 'MCP client', token_endpoint_auth_method: 'none' });
    for (const bad of [['http://evil.example.com/cb'], ['javascript:alert(1)'], ['https://x.example.com/cb#frag'], ['data:text/html,x'], [], 'x']) {
      const r = await register({ redirect_uris: bad });
      expect(r.status, JSON.stringify(bad)).toBe(400);
    }
    // A confidential-client request is overridden to a public client, not refused (RFC 7591 §3.2.1).
    expect(await (await register({ redirect_uris: ['https://a.example.com/cb'], token_endpoint_auth_method: 'client_secret_basic' })).json()).toMatchObject({ token_endpoint_auth_method: 'none' });
    for (const bad of [['search-ms:query=x'], ['ms-msdt:/id'], ['shell:startup']]) expect((await register({ redirect_uris: bad })).status).toBe(400);
    // Bidi / zero-width characters can't disguise the name on the consent page.
    expect((await (await register({ client_name: 'Cla\u202Eude\u200B', redirect_uris: ['https://a.example.com/cb'] })).json()).client_name).toBe('Claude');
  });
});

describe('authorize + token', () => {
  it('code + PKCE → a 1-hour API token of the user plus a refresh token; the token works on /mcp and is listed', async () => {
    const { body } = await signIn('read', 'write'); // the consent form can narrow, never widen what the client asked for
    expect(body).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'read' });
    expect(body.access_token).toMatch(/^ag_/);
    expect(body.refresh_token).toMatch(/^agrt_/);
    expect(await authenticateBearer(ctx, `Bearer ${body.access_token}`)).toMatchObject({ userId: 'm', tokenScope: 'read' });
    expect((await listApiTokens(ctx, { userId: 'm' })).map((t) => t.name)).toContain('MCP: Claude Code');
  });

  it('codes are single-use and burned by a wrong verifier; client and redirect must match', async () => {
    const { client, code, verifier, res } = await signIn();
    expect(res.status).toBe(200);
    const again = await post(handleToken, { grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client.client_id });
    expect((await again.json()).error).toBe('invalid_grant');

    const { verifier: v2, challenge } = pkce();
    const parsed = await parseAuthorizeRequest(ctx, { client_id: client.client_id, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256' });
    if (!('ok' in parsed)) throw new Error('expected ok');
    const code2 = new URL(await approveAuthorization(ctx, { userId: 'm' }, parsed.ok, 'write')).searchParams.get('code')!;
    expect((await (await post(handleToken, { grant_type: 'authorization_code', code: code2, code_verifier: pkce().verifier, client_id: client.client_id })).json()).error).toBe('invalid_grant');
    expect((await (await post(handleToken, { grant_type: 'authorization_code', code: code2, code_verifier: v2, client_id: client.client_id })).json()).error).toBe('invalid_grant'); // burned
  });

  it('refresh rotates; a reused refresh token kills the whole sign-in', async () => {
    const { client, body } = await signIn();
    const r1 = await (await post(handleToken, { grant_type: 'refresh_token', refresh_token: body.refresh_token, client_id: client.client_id })).json();
    expect(r1.access_token).toMatch(/^ag_/);
    expect(r1.refresh_token).not.toBe(body.refresh_token);
    // The old one comes back (stolen copy): refused, and the new tokens die too.
    expect((await (await post(handleToken, { grant_type: 'refresh_token', refresh_token: body.refresh_token, client_id: client.client_id })).json()).error).toBe('invalid_grant');
    expect(await authenticateBearer(ctx, `Bearer ${r1.access_token}`)).toBeNull();
    expect((await (await post(handleToken, { grant_type: 'refresh_token', refresh_token: r1.refresh_token, client_id: client.client_id })).json()).error).toBe('invalid_grant');
    expect(await ctx.db.selectFrom('audit_events').select('action').where('action', '=', 'token.refresh_reused').execute()).toHaveLength(1);
    // Narrowing only.
    const s2 = await signIn('read');
    expect((await (await post(handleToken, { grant_type: 'refresh_token', refresh_token: s2.body.refresh_token, client_id: s2.client.client_id, scope: 'write' })).json()).error).toBe('invalid_scope');
  });

  it('two refreshes of one token at once: the sign-in dies and nothing issued in the race stays usable', async () => {
    for (let i = 0; i < 5; i++) {
      const { client, body } = await signIn();
      const refresh = () => post(handleToken, { grant_type: 'refresh_token', refresh_token: body.refresh_token, client_id: client.client_id }).then((r) => r.json());
      const results = await Promise.all([refresh(), refresh()]);
      for (const r of results.filter((x) => x.access_token)) {
        expect(await authenticateBearer(ctx, `Bearer ${r.access_token}`)).toBeNull();
        expect((await (await post(handleToken, { grant_type: 'refresh_token', refresh_token: r.refresh_token, client_id: client.client_id })).json()).error).toBe('invalid_grant');
      }
      expect(await authenticateBearer(ctx, `Bearer ${body.access_token}`)).toBeNull();
    }
  });

  it('a replayed code revokes what its first use bought; rotation keeps one live access token per sign-in', async () => {
    const { client, code, verifier, body } = await signIn();
    const r1 = await (await post(handleToken, { grant_type: 'refresh_token', refresh_token: body.refresh_token, client_id: client.client_id })).json();
    expect(await authenticateBearer(ctx, `Bearer ${body.access_token}`)).toBeNull(); // rotated away
    expect(await authenticateBearer(ctx, `Bearer ${r1.access_token}`)).not.toBeNull();
    expect((await (await post(handleToken, { grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client.client_id })).json()).error).toBe('invalid_grant');
    expect(await authenticateBearer(ctx, `Bearer ${r1.access_token}`)).toBeNull();
  });

  it('revoking the access token under API tokens, or turning tokens off, ends refreshing', async () => {
    const a = await signIn();
    const tok = (await listApiTokens(ctx, { userId: 'm' })).find((t) => t.name === 'MCP: Claude Code' && !t.revokedAt)!;
    await revokeApiToken(ctx, { userId: 'm' }, tok.id);
    expect((await (await post(handleToken, { grant_type: 'refresh_token', refresh_token: a.body.refresh_token, client_id: a.client.client_id })).json()).error).toBe('invalid_grant');

    const b = await signIn();
    await setTokenPermission(ctx, { userId: 'root' }, 'm', false);
    expect((await (await post(handleToken, { grant_type: 'refresh_token', refresh_token: b.body.refresh_token, client_id: b.client.client_id })).json()).error).toBe('invalid_grant');
  });

  it('authorize: unknown client or unregistered redirect is shown, never redirected; other errors go back to the client', async () => {
    expect(await parseAuthorizeRequest(ctx, { client_id: 'nope' })).toMatchObject({ fatal: expect.stringMatching(/Unknown client/) });
    const client = await (await register({ redirect_uris: ['https://app.example.com/cb'] })).json();
    expect(await parseAuthorizeRequest(ctx, { client_id: client.client_id, redirect_uri: 'https://evil.example.com/cb' })).toMatchObject({ fatal: expect.any(String) });
    // Request errors before consent are shown on our page, never redirected to the (self-registered) client.
    expect(await parseAuthorizeRequest(ctx, { client_id: client.client_id, response_type: 'code', state: 's' })).toMatchObject({ fatal: expect.stringMatching(/PKCE/) });
    expect(await parseAuthorizeRequest(ctx, { client_id: client.client_id })).toMatchObject({ fatal: expect.stringMatching(/response_type/) });
    expect(await parseAuthorizeRequest(ctx, { client_id: client.client_id, response_type: 'code', code_challenge: pkce().challenge, code_challenge_method: 'S256', resource: 'https://other.example.com/mcp' })).toMatchObject({ fatal: expect.stringMatching(/resource/) });
    // Loopback: any port, but no fragment or userinfo smuggled in.
    const loop = await (await register()).json();
    for (const uri of ['http://127.0.0.1:1/callback#x', 'http://u@127.0.0.1:1/callback', 'http://localhost:1/callback']) {
      expect(await parseAuthorizeRequest(ctx, { client_id: loop.client_id, redirect_uri: uri })).toMatchObject({ fatal: expect.any(String) });
    }
    // Non-loopback redirects must match exactly (no port games).
    expect(await parseAuthorizeRequest(ctx, { client_id: client.client_id, redirect_uri: 'https://app.example.com:8443/cb' })).toMatchObject({ fatal: expect.any(String) });
  });

  it('tokens turned off: no approval; GC drops idle clients', async () => {
    await setTokenPermission(ctx, { userId: 'root' }, 'm', false);
    const client = await (await register()).json();
    const parsed = await parseAuthorizeRequest(ctx, { client_id: client.client_id, response_type: 'code', code_challenge: pkce().challenge, code_challenge_method: 'S256' });
    if (!('ok' in parsed)) throw new Error('expected ok');
    await expect(approveAuthorization(ctx, { userId: 'm' }, parsed.ok, 'write')).rejects.toThrow(/turned off/);
    await pruneOauth(ctx, Date.now() + 2 * 86_400_000);
    expect(await ctx.db.selectFrom('oauth_clients').select('id').execute()).toEqual([]);
  });
});
