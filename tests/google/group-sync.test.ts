import { afterEach, describe, expect, it, vi } from 'vitest';
import { testCtx, seed } from '../helpers/seed';
import { fakeDirectory } from '../helpers/fake-directory';
import { runGroupSync, syncGrant } from '@/jobs/group-sync';
import type { Ctx } from '@/domain/ctx';
import type { DirectoryMember } from '@/google/directory';

let cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const c of cleanups.reverse()) await c(); cleanups = []; });

const GOOGLE = 'https://accounts.google.com';
const U = (email: string, id = email.split('@')[0]): DirectoryMember => ({ id, email, type: 'USER', status: 'ACTIVE' });
const now = () => new Date().toISOString();

async function setup(groups: Record<string, DirectoryMember[]>, opts: Parameters<typeof fakeDirectory>[1] = {}) {
  const t = await testCtx({ google: { clientEmail: 'sa@x', privateKey: 'k', adminSubject: 'admin@corp.com' } });
  cleanups.push(t.cleanup);
  const dir = fakeDirectory(groups, opts);
  const ctx: Ctx = { ...t.ctx, directory: dir };
  const s = seed(ctx.db);
  await s.user('boss', { admin: true });
  await s.entity('acme', 'boss');
  await s.member('acme', 'boss', 'admin');
  await s.project('p1', 'acme', 'boss');
  await s.share('project', 'p1', 'boss', 'owner');
  for (const [id, issuer] of [['g', GOOGLE], ['o', 'https://other.example.com']]) {
    await ctx.db.insertInto('identity_providers').values({ id, kind: id === 'g' ? 'google' : 'oidc', name: id, issuer, client_id: 'c', client_secret_enc: 'x', enabled: 1, created_at: now() }).execute();
  }
  /** user `id` with email `${id}@corp.com`, signed in via Google (default) or another issuer, or none. */
  const user = async (id: string, via: 'google' | 'other' | 'none' = 'google') => {
    await ctx.db.insertInto('users').values({ id, email: `${id}@corp.com`, name: id, status: 'active', is_instance_admin: 0, created_at: now() }).execute();
    if (via !== 'none') {
      await ctx.db.insertInto('identities').values({ id: `i-${id}`, user_id: id, provider_id: via === 'google' ? 'g' : 'o', issuer: via === 'google' ? GOOGLE : 'https://other.example.com', subject: id, email: `${id.toUpperCase()}@corp.com`, created_at: now() }).execute();
    }
  };
  const grant = async (id: string, scope: 'entity' | 'project', group: string, role: string) => {
    await ctx.db.insertInto('group_grants').values({ id, scope, target_id: scope === 'entity' ? 'acme' : 'p1', entity_id: 'acme', group_email: group, role, created_by: 'boss', created_at: now(), last_synced_at: null, last_error: null }).execute();
  };
  const share = (userId: string) => ctx.db.selectFrom('share_members').select(['role', 'source']).where('target_type', '=', 'project').where('target_id', '=', 'p1').where('user_id', '=', userId).executeTakeFirst();
  const member = (userId: string) => ctx.db.selectFrom('entity_members').select(['role', 'source']).where('entity_id', '=', 'acme').where('user_id', '=', userId).executeTakeFirst();
  return { ctx, dir, s, user, grant, share, member };
}

describe('syncGrant', () => {
  it('materializes Google members at the grant role and removes them after they leave', async () => {
    const t = await setup({ 'eng@corp.com': [U('ann@corp.com')] });
    await t.user('ann');
    await t.grant('gr1', 'project', 'eng@corp.com', 'commenter');
    expect(await syncGrant(t.ctx, 'gr1')).toEqual({ ok: true });
    expect(await t.share('ann')).toEqual({ role: 'commenter', source: 'group:gr1' });
    t.dir.groups['eng@corp.com'] = [];
    await syncGrant(t.ctx, 'gr1');
    expect(await t.share('ann')).toBeUndefined();
    const g = await t.ctx.db.selectFrom('group_grants').selectAll().where('id', '=', 'gr1').executeTakeFirstOrThrow();
    expect(g.last_synced_at).not.toBeNull();
    expect((await t.ctx.db.selectFrom('audit_events').select('action').where('action', '=', 'group_sync.applied').execute()).length).toBe(2);
  });

  it('non-Google identity never materialized', async () => {
    const t = await setup({ 'eng@corp.com': [U('pw@corp.com'), U('oidc@corp.com')] });
    await t.user('pw', 'none');
    await t.user('oidc', 'other');
    await t.grant('gr1', 'project', 'eng@corp.com', 'viewer');
    await syncGrant(t.ctx, 'gr1');
    expect(await t.share('pw')).toBeUndefined();
    expect(await t.share('oidc')).toBeUndefined();
  });

  it('page-2 failure keeps last-known members', async () => {
    let fail = false;
    const t = await setup({ 'eng@corp.com': [U('ann@corp.com')] }, { failOn: () => fail });
    await t.user('ann');
    await t.grant('gr1', 'project', 'eng@corp.com', 'viewer');
    await syncGrant(t.ctx, 'gr1');
    fail = true;
    const r = await syncGrant(t.ctx, 'gr1');
    expect(r.ok).toBe(false);
    expect(await t.share('ann')).toEqual({ role: 'viewer', source: 'group:gr1' });
    expect(await t.ctx.db.selectFrom('group_grant_members').select(['subject', 'email']).execute()).toEqual([{ subject: 'ann', email: 'ann@corp.com' }]);
    const g = await t.ctx.db.selectFrom('group_grants').selectAll().where('id', '=', 'gr1').executeTakeFirstOrThrow();
    expect(Number(g.failures)).toBe(1);
    expect(g.last_error).toMatch(/fake directory failure/);
    expect(await t.ctx.db.selectFrom('audit_events').select('action').where('action', '=', 'group_sync.failed').execute()).toHaveLength(1);
    fail = false;
    await syncGrant(t.ctx, 'gr1');
    expect(Number((await t.ctx.db.selectFrom('group_grants').select('failures').executeTakeFirstOrThrow()).failures)).toBe(0);
  });

  it('a second sync in the same millisecond still removes people who left the group', async () => {
    const t = await setup({ 'a@corp.com': [U('ann@corp.com')], 'b@corp.com': [U('ann@corp.com')] });
    await t.user('ann');
    await t.grant('gv', 'project', 'a@corp.com', 'viewer');
    await t.grant('ge', 'project', 'b@corp.com', 'editor');
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-11-19T10:00:00.000Z')); // every sync below starts in this same millisecond
      await syncGrant(t.ctx, 'gv');
      await syncGrant(t.ctx, 'ge');
      expect(await t.share('ann')).toEqual({ role: 'editor', source: 'group:ge' });
      t.dir.groups['b@corp.com'] = [];
      await syncGrant(t.ctx, 'ge');
      expect(await t.share('ann')).toEqual({ role: 'viewer', source: 'group:gv' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('two grants on one target → highest role; removing one keeps the other', async () => {
    const t = await setup({ 'a@corp.com': [U('ann@corp.com')], 'b@corp.com': [U('ann@corp.com')] });
    await t.user('ann');
    await t.grant('gv', 'project', 'a@corp.com', 'viewer');
    await t.grant('ge', 'project', 'b@corp.com', 'editor');
    await syncGrant(t.ctx, 'gv');
    await syncGrant(t.ctx, 'ge');
    expect(await t.share('ann')).toEqual({ role: 'editor', source: 'group:ge' });
    t.dir.groups['b@corp.com'] = [];
    await syncGrant(t.ctx, 'ge');
    expect(await t.share('ann')).toEqual({ role: 'viewer', source: 'group:gv' });
  });

  it('direct role is never touched by group sync', async () => {
    const t = await setup({ 'eng@corp.com': [U('ann@corp.com')] });
    await t.user('ann');
    await t.s.share('project', 'p1', 'ann', 'commenter');
    await t.grant('gr1', 'project', 'eng@corp.com', 'editor');
    await syncGrant(t.ctx, 'gr1');
    expect(await t.share('ann')).toEqual({ role: 'commenter', source: 'direct' });
    t.dir.groups['eng@corp.com'] = [];
    await syncGrant(t.ctx, 'gr1');
    expect(await t.share('ann')).toEqual({ role: 'commenter', source: 'direct' });
  });

  it('losing a group entity membership downgrades their owner shares to editor', async () => {
    const t = await setup({ 'all@corp.com': [U('ann@corp.com')] });
    await t.user('ann');
    await t.grant('ge', 'entity', 'all@corp.com', 'member');
    await syncGrant(t.ctx, 'ge');
    expect(await t.member('ann')).toEqual({ role: 'member', source: 'group:ge' });
    await t.s.project('p2', 'acme', 'ann');
    await t.s.share('project', 'p2', 'ann', 'owner');
    t.dir.groups['all@corp.com'] = [];
    await syncGrant(t.ctx, 'ge');
    expect(await t.member('ann')).toBeUndefined();
    expect((await t.ctx.db.selectFrom('share_members').select('role').where('target_id', '=', 'p2').where('user_id', '=', 'ann').executeTakeFirstOrThrow()).role).toBe('editor');
  });

  it('external sharing off → project grant skips non-members', async () => {
    const t = await setup({ 'eng@corp.com': [U('ann@corp.com'), U('bob@corp.com')] });
    await t.ctx.db.updateTable('entities').set({ allow_external_sharing: 0 }).execute();
    await t.user('ann');
    await t.user('bob');
    await t.s.member('acme', 'bob');
    await t.grant('gr1', 'project', 'eng@corp.com', 'viewer');
    await syncGrant(t.ctx, 'gr1');
    expect(await t.share('ann')).toBeUndefined();
    expect(await t.share('bob')).toEqual({ role: 'viewer', source: 'group:gr1' });
  });

  it('deactivated users get no row', async () => {
    const t = await setup({ 'eng@corp.com': [U('ann@corp.com')] });
    await t.user('ann');
    await t.ctx.db.updateTable('users').set({ status: 'deactivated' }).where('id', '=', 'ann').execute();
    await t.grant('gr1', 'project', 'eng@corp.com', 'viewer');
    await syncGrant(t.ctx, 'gr1');
    expect(await t.share('ann')).toBeUndefined();
  });
});

describe('runGroupSync', () => {
  it('continues past a failing grant', async () => {
    const t = await setup({ 'ok@corp.com': [U('ann@corp.com')], 'bad@corp.com': [] }, { failOn: (g) => g === 'bad@corp.com' });
    await t.user('ann');
    await t.grant('g1', 'project', 'bad@corp.com', 'viewer');
    await t.grant('g2', 'project', 'ok@corp.com', 'viewer');
    expect(await runGroupSync(t.ctx)).toEqual({ grants: 2, failed: 1 });
    expect(await t.share('ann')).toEqual({ role: 'viewer', source: 'group:g2' });
  });
});

describe('review fixes', () => {
  it('I-1: matched on the Google account id, not the stored email (unverified link / recycled address)', async () => {
    const t = await setup({ 'eng@corp.com': [U('bob@corp.com', 'bob-new')] });
    await t.user('bob'); // Google identity subject 'bob' (the old bob), email bob@corp.com
    await t.grant('gr1', 'project', 'eng@corp.com', 'viewer');
    await syncGrant(t.ctx, 'gr1');
    expect(await t.share('bob')).toBeUndefined();
  });

  it('I-2a: a departed group admin is removed when a direct admin remains, whatever the row order', async () => {
    const t = await setup({ 'adm@corp.com': [U('alice@corp.com')], 'mem@corp.com': [U('carol@corp.com')] });
    await t.user('alice');
    await t.user('carol');
    await t.grant('ga', 'entity', 'adm@corp.com', 'admin');
    await t.grant('gm', 'entity', 'mem@corp.com', 'member');
    await syncGrant(t.ctx, 'ga');
    await syncGrant(t.ctx, 'gm');
    t.dir.groups['adm@corp.com'] = [];
    t.dir.groups['mem@corp.com'] = [];
    await t.ctx.db.deleteFrom('group_grant_members').execute(); // both leave, then one reconcile sees both
    const { reconcileTarget } = await import('@/jobs/group-sync');
    await t.ctx.db.transaction().execute((trx) => reconcileTarget(t.ctx, trx, { scope: 'entity', targetId: 'acme' }));
    expect(await t.member('alice')).toBeUndefined();
    expect(await t.member('carol')).toBeUndefined();
  });

  it('I-2b: demoting or removing the only admins (all group-sourced) is held back', async () => {
    const t = await setup({ 'adm@corp.com': [U('alice@corp.com')], 'mem@corp.com': [U('alice@corp.com')] });
    await t.ctx.db.deleteFrom('entity_members').where('user_id', '=', 'boss').execute(); // no direct admin
    await t.user('alice');
    await t.grant('ga', 'entity', 'adm@corp.com', 'admin');
    await t.grant('gm', 'entity', 'mem@corp.com', 'member');
    await syncGrant(t.ctx, 'ga');
    await syncGrant(t.ctx, 'gm');
    t.dir.groups['adm@corp.com'] = [];
    await syncGrant(t.ctx, 'ga'); // alice would drop to member → entity with no admin
    expect(await t.member('alice')).toMatchObject({ role: 'admin' });
  });

  it('I-3: a database error in one grant is recorded and the run goes on', async () => {
    const t = await setup({ 'a@corp.com': [U('ann@corp.com')], 'b@corp.com': [U('ann@corp.com')] }, {
      onList: async (g) => { if (g === 'a@corp.com') await t.ctx.db.deleteFrom('group_grants').where('id', '=', 'g1').execute(); },
    });
    await t.user('ann');
    await t.grant('g1', 'project', 'a@corp.com', 'viewer'); // deleted mid-sync → FK error on the cache insert
    await t.grant('g2', 'project', 'b@corp.com', 'viewer');
    expect(await runGroupSync(t.ctx)).toEqual({ grants: 2, failed: 1 });
    expect(await t.share('ann')).toEqual({ role: 'viewer', source: 'group:g2' });
  });

  it('I-7: a sync whose snapshot predates a login does not undo what the login recorded', async () => {
    let hold: (() => void) | undefined;
    const t = await setup({ 'eng@corp.com': [] }, { onList: () => new Promise<void>((r) => { hold = r; }) });
    await t.user('ann');
    await t.grant('gr1', 'project', 'eng@corp.com', 'viewer');
    const sync = syncGrant(t.ctx, 'gr1'); // fetches the (empty) member list, then waits
    await new Promise((r) => setTimeout(r, 5));
    // ann joins the group and signs in while the sync is in flight
    const { applyGoogleAccess } = await import('@/auth/google-access');
    await applyGoogleAccess(t.ctx, 'ann', { iss: GOOGLE, sub: 'ann', email: 'ann@corp.com', emailVerified: true }, { grants: [{ grantId: 'gr1', member: true }], cachedGrantIds: [], domainEntityIds: [] });
    expect(await t.share('ann')).toMatchObject({ role: 'viewer' });
    hold!();
    await sync;
    expect(await t.share('ann')).toMatchObject({ role: 'viewer' });
  });
});
