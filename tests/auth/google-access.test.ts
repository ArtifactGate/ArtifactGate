import { afterEach, describe, expect, it } from 'vitest';
import { testCtx, seed } from '../helpers/seed';
import { fakeDirectory } from '../helpers/fake-directory';
import { admitLogin } from '@/auth/admission';
import { applyGoogleAccess, checkGoogleAccess } from '@/auth/google-access';
import type { LoginClaims } from '@/auth/oidc';
import { syncGrant } from '@/jobs/group-sync';
import type { Ctx } from '@/domain/ctx';

let cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const c of cleanups.reverse()) await c(); cleanups = []; });
const GOOGLE = 'https://accounts.google.com';
const now = () => new Date().toISOString();

async function setup(opts: Parameters<typeof fakeDirectory>[1] = {}) {
  const t = await testCtx({ google: { clientEmail: 'a', privateKey: 'k', adminSubject: 's' } });
  cleanups.push(t.cleanup);
  const ann = { id: 'ann-sub', email: 'ann@corp.com', type: 'USER' as const, status: 'ACTIVE' };
  const dir = fakeDirectory({ 'eng@corp.com': [ann], 'ops@corp.com': [ann] }, opts);
  const ctx: Ctx = { ...t.ctx, directory: dir };
  const s = seed(ctx.db);
  await s.user('boss', { admin: true });
  await s.entity('acme', 'boss');
  await s.member('acme', 'boss', 'admin');
  await s.project('p1', 'acme', 'boss');
  for (const [id, issuer] of [['g', GOOGLE], ['o', 'https://other.example.com']]) {
    await ctx.db.insertInto('identity_providers').values({ id, kind: id === 'g' ? 'google' : 'oidc', name: id, issuer, client_id: 'c', client_secret_enc: 'x', enabled: 1, created_at: now() }).execute();
  }
  const grant = (id: string, group: string, scope: 'entity' | 'project' = 'project', role = 'viewer') =>
    ctx.db.insertInto('group_grants').values({ id, scope, target_id: scope === 'entity' ? 'acme' : 'p1', entity_id: 'acme', group_email: group, role, created_by: 'boss', created_at: now(), last_synced_at: null, last_error: null }).execute();
  return { ctx, dir, s, grant };
}
const claims = (o: Partial<LoginClaims> = {}): LoginClaims => ({ iss: GOOGLE, sub: 'ann-sub', email: 'Ann@corp.com', emailVerified: true, hd: 'corp.com', ...o });

/** What the callback route does. */
async function login(ctx: Ctx, c: LoginClaims, idpId = 'g') {
  const google = await checkGoogleAccess(ctx, c);
  const r = await admitLogin(ctx, { idpId, claims: c, google });
  if ('userId' in r) await applyGoogleAccess(ctx, r.userId, c, google);
  return r;
}
const shareOf = async (ctx: Ctx, email: string) => ctx.db.selectFrom('share_members').innerJoin('users', 'users.id', 'share_members.user_id')
  .select(['share_members.role', 'share_members.source']).where('users.email', '=', email).executeTakeFirst();

describe('Google sign-in', () => {
  it('new user in a granted group → admitted (rule 5b) with the group role', async () => {
    const { ctx, grant } = await setup();
    await grant('gr1', 'eng@corp.com');
    const r = await login(ctx, claims());
    expect('userId' in r).toBe(true);
    expect(await shareOf(ctx, 'ann@corp.com')).toEqual({ role: 'viewer', source: 'group:gr1' });
    const [a] = await ctx.db.selectFrom('audit_events').select('metadata').where('action', '=', 'login.succeeded').execute();
    expect(JSON.parse(a.metadata).rule).toBe('5b');
  });

  it('not in any group, no linked domain → denied', async () => {
    const { ctx, grant } = await setup();
    await grant('gr1', 'eng@corp.com');
    expect(await login(ctx, claims({ email: 'zed@corp.com', sub: 'z' }))).toEqual({ refused: 'denied' });
  });

  it('linked domain: hd must match; consumer account (no hd) is denied and joins nothing', async () => {
    const { ctx } = await setup();
    await ctx.db.insertInto('entity_domains').values({ entity_id: 'acme', domain: 'corp.com', created_by: 'boss', created_at: now() }).execute();
    expect(await login(ctx, claims({ email: 'zed@corp.com', sub: 'z', hd: undefined }))).toEqual({ refused: 'denied' });
    expect(await login(ctx, claims({ email: 'zed@corp.com', sub: 'z2', hd: 'other.com' }))).toEqual({ refused: 'denied' });
    const r = await login(ctx, claims({ email: 'zed@corp.com', sub: 'z3' }));
    expect('userId' in r).toBe(true);
    expect(await ctx.db.selectFrom('entity_members').select(['role', 'source']).where('user_id', '=', (r as { userId: string }).userId).executeTakeFirst()).toEqual({ role: 'member', source: 'domain' });
  });

  it('a non-Google issuer is never checked against groups', async () => {
    const { ctx, grant } = await setup();
    await grant('gr1', 'eng@corp.com');
    expect(await checkGoogleAccess(ctx, claims({ iss: 'https://other.example.com' }))).toEqual({ grants: [], cachedGrantIds: [], domainEntityIds: [] });
    expect(await login(ctx, claims({ iss: 'https://other.example.com' }), 'o')).toEqual({ refused: 'denied' });
  });

  it('existing Google user who left the group loses the group row at their next login', async () => {
    const { ctx, dir, grant } = await setup();
    await grant('gr1', 'eng@corp.com');
    await login(ctx, claims());
    dir.groups['eng@corp.com'] = [];
    await login(ctx, claims());
    expect(await shareOf(ctx, 'ann@corp.com')).toBeUndefined();
  });

  it('a failing hasMember leaves that grant as it was; others still apply; login succeeds', async () => {
    let failEng = false;
    const { ctx, grant } = await setup({ failOn: (g) => failEng && g === 'eng@corp.com' });
    await grant('gr1', 'eng@corp.com');
    await syncGrant(ctx, 'gr1'); // ann not a user yet: cache only
    failEng = true;
    await grant('gr2', 'ops@corp.com', 'entity', 'member');
    const r = await login(ctx, claims());
    expect('userId' in r).toBe(true);
    expect(await shareOf(ctx, 'ann@corp.com')).toEqual({ role: 'viewer', source: 'group:gr1' }); // from the cache synced earlier
    expect(await ctx.db.selectFrom('entity_members').select('source').where('user_id', '=', (r as { userId: string }).userId).executeTakeFirst()).toEqual({ source: 'group:gr2' });
  });

  it('refreshes the identity email', async () => {
    const { ctx, grant } = await setup();
    await grant('gr1', 'eng@corp.com');
    await login(ctx, claims());
    await login(ctx, claims({ email: 'ann@corp.com' }));
    expect((await ctx.db.selectFrom('identities').select('email').where('subject', '=', 'ann-sub').executeTakeFirstOrThrow()).email).toBe('ann@corp.com');
  });
});

describe('I-4: Google slow or down at sign-in', () => {
  it('checks finish within the deadline; a member the sync already knows is still admitted from the cache', async () => {
    const { ctx, grant } = await setup({ hang: () => true });
    await grant('gr1', 'eng@corp.com');
    await ctx.db.insertInto('group_grant_members').values({ grant_id: 'gr1', subject: 'ann-sub', email: 'ann@corp.com', member: 1, checked_at: now() }).execute();
    const t0 = Date.now();
    const access = await checkGoogleAccess(ctx, claims(), { deadlineMs: 50 });
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(access).toMatchObject({ grants: [], cachedGrantIds: ['gr1'] });
    const r = await admitLogin(ctx, { idpId: 'g', claims: claims(), google: access });
    expect('userId' in r).toBe(true);
  });
});
