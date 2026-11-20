/**
 * Minimal real OIDC provider for tests and local dev (no module mocks).
 *   programmatic: const idp = await startStubIdp(); ... idp.close()
 *   standalone:   pnpm tsx tests/helpers/stub-idp.ts --serve   (STUB_PORT=4000, STUB_EMAIL=dev@example.com)
 * Auto-approves every /authorize request — never run it anywhere but localhost.
 */
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose';

type Claims = Record<string, unknown>;
/** `hits` counts requests per path (e.g. how often the JWKS was fetched). */
export type StubIdp = { issuer: string; close: () => Promise<void>; setClaims: (c: Claims) => void; hits: Record<string, number> };

const subFor = (email: string) => `stub-${crypto.createHash('sha256').update(email).digest('hex').slice(0, 16)}`;

export async function startStubIdp(opts: { port?: number; email?: string; rogueKey?: boolean } = {}): Promise<StubIdp> {
  const email = opts.email ?? 'dev@example.com';
  const kid = 'stub-1';
  const { publicKey, privateKey } = await generateKeyPair('ES256', { extractable: true });
  // rogueKey: sign id_tokens with a key that is NOT in the published JWKS (same kid).
  const signer: CryptoKey = opts.rogueKey ? (await generateKeyPair('ES256')).privateKey : privateKey;
  const jwk = { ...(await exportJWK(publicKey)), kid, alg: 'ES256', use: 'sig' };
  let extra: Claims = {};
  const codes = new Map<string, { clientId: string; redirectUri: string; nonce?: string; challenge: string }>();

  const json = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
  };
  const readForm = async (req: http.IncomingMessage) => {
    let s = '';
    for await (const chunk of req) s += chunk;
    return new URLSearchParams(s);
  };

  const hits: Record<string, number> = {};
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', issuer);
    hits[url.pathname] = (hits[url.pathname] ?? 0) + 1;
    try {
      if (url.pathname === '/.well-known/openid-configuration') {
        return json(res, 200, {
          issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`,
          response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['ES256'],
          code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['client_secret_post', 'none'],
        });
      }
      if (url.pathname === '/jwks') return json(res, 200, { keys: [jwk] });
      if (url.pathname === '/authorize') {
        const p = url.searchParams;
        const redirectUri = p.get('redirect_uri');
        if (!redirectUri || p.get('response_type') !== 'code' || p.get('code_challenge_method') !== 'S256' || !p.get('code_challenge')) {
          return json(res, 400, { error: 'invalid_request' });
        }
        const code = crypto.randomBytes(16).toString('base64url');
        codes.set(code, { clientId: p.get('client_id') ?? '', redirectUri, nonce: p.get('nonce') ?? undefined, challenge: p.get('code_challenge')! });
        const back = new URL(redirectUri);
        back.searchParams.set('code', code);
        if (p.get('state')) back.searchParams.set('state', p.get('state')!);
        res.writeHead(302, { location: back.toString() }).end();
        return;
      }
      if (url.pathname === '/token' && req.method === 'POST') {
        const f = await readForm(req);
        const code = f.get('code') ?? '';
        const c = codes.get(code);
        codes.delete(code);
        const verifier = f.get('code_verifier') ?? '';
        const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
        if (f.get('grant_type') !== 'authorization_code' || !c || c.redirectUri !== f.get('redirect_uri') || c.challenge !== challenge
          || (f.get('client_id') && f.get('client_id') !== c.clientId)) {
          return json(res, 400, { error: 'invalid_grant' });
        }
        const idToken = await new SignJWT({ email, email_verified: true, name: 'Stub User', nonce: c.nonce, ...extra })
          .setProtectedHeader({ alg: 'ES256', kid }).setIssuer(issuer).setSubject(String(extra.sub ?? subFor(String(extra.email ?? email))))
          .setAudience(c.clientId).setIssuedAt().setExpirationTime('5m').sign(signer);
        return json(res, 200, { access_token: crypto.randomBytes(16).toString('base64url'), token_type: 'Bearer', expires_in: 300, id_token: idToken });
      }
      json(res, 404, { error: 'not_found' });
    } catch (e) {
      json(res, 500, { error: 'server_error', error_description: String(e) });
    }
  });

  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, '127.0.0.1', resolve));
  const issuer = `http://localhost:${(server.address() as AddressInfo).port}`;
  return {
    issuer,
    hits,
    setClaims: (c) => { extra = c; },
    close: () => new Promise<void>((resolve, reject) => {
      server.closeAllConnections();
      server.close((e) => (e ? reject(e) : resolve()));
    }),
  };
}

if (process.argv.includes('--serve')) {
  const email = process.env.STUB_EMAIL || 'dev@example.com';
  startStubIdp({ port: Number(process.env.STUB_PORT || 4000), email }).then((idp) => {
    console.log(`stub IdP: issuer ${idp.issuer} (any client id/secret), user ${JSON.stringify(email)} sub ${subFor(email)}`);
  });
}
