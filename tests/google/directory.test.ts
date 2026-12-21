import { describe, expect, it } from 'vitest';
import { exportPKCS8, exportSPKI, generateKeyPair, importSPKI, jwtVerify } from 'jose';
import { createDirectory, DirectoryError, expandGroup } from '@/google/directory';
import { fakeDirectory } from '../helpers/fake-directory';

const keys = await generateKeyPair('RS256', { extractable: true });
const cfg = { clientEmail: 'sync@p.iam.gserviceaccount.com', privateKey: await exportPKCS8(keys.privateKey), adminSubject: 'admin@corp.com' };
const pub = await importSPKI(await exportSPKI(keys.publicKey), 'RS256');

type Route = (url: URL, init: RequestInit) => Response | Promise<Response>;
function fakeFetch(route: Route) {
  const calls: { url: URL; init: RequestInit }[] = [];
  let tokens = 0;
  const f = (async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    if (url.href === 'https://oauth2.googleapis.com/token') {
      tokens++;
      const assertion = new URLSearchParams(String(init.body)).get('assertion')!;
      const { payload } = await jwtVerify(assertion, pub, { audience: 'https://oauth2.googleapis.com/token' });
      expect(payload).toMatchObject({ iss: cfg.clientEmail, sub: 'admin@corp.com', scope: 'https://www.googleapis.com/auth/admin.directory.group.readonly' });
      return Response.json({ access_token: `tok${tokens}`, expires_in: 3600 });
    }
    expect(new Headers(init.headers).get('authorization')).toMatch(/^Bearer tok\d$/);
    return route(url, init);
  }) as typeof fetch;
  return { f, calls, tokenCount: () => tokens };
}

describe('createDirectory', () => {
  it('lists members across pages and caches the access token', async () => {
    const { f, tokenCount } = fakeFetch((url) => {
      expect(url.pathname).toBe('/admin/directory/v1/groups/eng%40corp.com/members');
      return url.searchParams.get('pageToken') === 'p2'
        ? Response.json({ members: [{ email: 'b@corp.com', type: 'USER', status: 'ACTIVE' }] })
        : Response.json({ members: [{ email: 'a@corp.com', type: 'USER', status: 'ACTIVE' }], nextPageToken: 'p2' });
    });
    const dir = createDirectory(cfg, f);
    expect((await dir.listMembers('eng@corp.com')).map((m) => m.email)).toEqual(['a@corp.com', 'b@corp.com']);
    await dir.listMembers('eng@corp.com');
    expect(tokenCount()).toBe(1);
  });

  it('hasMember and groupExists', async () => {
    const { f } = fakeFetch((url) => {
      if (url.pathname === '/admin/directory/v1/groups/eng%40corp.com/hasMember/a%40corp.com') return Response.json({ isMember: true });
      if (url.pathname === '/admin/directory/v1/groups/eng%40corp.com') return Response.json({ email: 'eng@corp.com' });
      return Response.json({ error: { code: 404 } }, { status: 404 });
    });
    const dir = createDirectory(cfg, f);
    expect(await dir.hasMember('eng@corp.com', 'a@corp.com')).toBe(true);
    expect(await dir.groupExists('eng@corp.com')).toBe(true);
    expect(await dir.groupExists('nope@corp.com')).toBe(false);
  });

  it('retries a 503, not a 403', async () => {
    let n = 0;
    const { f } = fakeFetch(() => (++n === 1 ? new Response('busy', { status: 503 }) : Response.json({ isMember: false })));
    expect(await createDirectory(cfg, f, { retryBaseMs: 1 }).hasMember('g@corp.com', 'a@corp.com')).toBe(false);
    expect(n).toBe(2);
    let m = 0;
    const { f: f2 } = fakeFetch(() => { m++; return Response.json({ error: { message: 'Not Authorized' } }, { status: 403 }); });
    const err = await createDirectory(cfg, f2, { retryBaseMs: 1 }).hasMember('g@corp.com', 'a@corp.com').catch((e) => e);
    expect(err).toBeInstanceOf(DirectoryError);
    expect(err.status).toBe(403);
    expect(m).toBe(1);
  });

  it('refuses a response body over the cap', async () => {
    const { f } = fakeFetch(() => new Response('x'.repeat(2000)));
    await expect(createDirectory(cfg, f, { maxBodyBytes: 1000 }).listMembers('g@corp.com')).rejects.toBeInstanceOf(DirectoryError);
  });
});

describe('createDirectory: what is retried', () => {
  it('a network failure is retried; an unexpected local error is not', async () => {
    let n = 0;
    const net = (async () => { n++; throw new TypeError('fetch failed'); }) as typeof fetch;
    await expect(createDirectory(cfg, net, { retryBaseMs: 1 }).groupExists('g@corp.com')).rejects.toThrow(/unreachable/);
    expect(n).toBe(3);
    let m = 0;
    const odd = (async () => { m++; throw new RangeError('boom'); }) as typeof fetch;
    await expect(createDirectory(cfg, odd, { retryBaseMs: 1 }).groupExists('g@corp.com')).rejects.toThrow(/boom/);
    expect(m).toBe(1);
  });
});

describe('expandGroup', () => {
  const U = (email: string, status = 'ACTIVE') => ({ id: email.split('@')[0].toLowerCase(), email, type: 'USER' as const, status });
  const G = (email: string) => ({ email, type: 'GROUP' as const });
  it('expands nested groups, lowercases, skips suspended users and CUSTOMER members', async () => {
    const dir = fakeDirectory({
      'a@corp.com': [U('One@Corp.com'), G('b@corp.com'), { email: '', type: 'CUSTOMER' }],
      'b@corp.com': [U('two@corp.com'), U('gone@corp.com', 'SUSPENDED'), G('c@corp.com')],
      'c@corp.com': [U('three@corp.com')],
    });
    expect([...(await expandGroup(dir, 'a@corp.com')).values()].sort()).toEqual(['one@corp.com', 'three@corp.com', 'two@corp.com']);
  });
  it('survives cycles', async () => {
    const dir = fakeDirectory({ 'a@corp.com': [G('b@corp.com'), U('x@corp.com')], 'b@corp.com': [G('a@corp.com')] });
    expect([...(await expandGroup(dir, 'a@corp.com')).entries()]).toEqual([['x', 'x@corp.com']]);
  });
  it('refuses nesting deeper than 10', async () => {
    const groups: Record<string, ReturnType<typeof G>[]> = {};
    for (let i = 0; i < 12; i++) groups[`g${i}@corp.com`] = [G(`g${i + 1}@corp.com`)];
    groups['g12@corp.com'] = [];
    await expect(expandGroup(fakeDirectory(groups), 'g0@corp.com')).rejects.toThrow(/nesting deeper than 10/);
  });
});
