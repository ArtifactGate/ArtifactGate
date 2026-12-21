import { afterEach, describe, expect, it } from 'vitest';
import { testCtx, seed } from '../helpers/seed';
import { fakeDirectory } from '../helpers/fake-directory';
import { createGroupGrant, deleteGroupGrant, listGroupGrants, setGroupGrantRole } from '@/domain/group-grants';
import { linkDomain, listDomains, unlinkDomain } from '@/domain/entity-domains';
import { removeEntityMember } from '@/domain/entities';
import type { Ctx } from '@/domain/ctx';

let cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const c of cleanups.reverse()) await c(); cleanups = []; });
const GOOGLE = 'https://accounts.google.com';
const now = () => new Date().toISOString();

async function setup(google = true) {
  const t = await testCtx(google ? { google: { clientEmail: 'a', privateKey: 'k', adminSubject: 's' } } : {});
  cleanups.push(t.cleanup);
  const ctx: Ctx = { ...t.ctx, ...(google && { directory: fakeDirectory({ 'eng@corp.com': [{ id: 'ann', email: 'ann@corp.com', type: 'USER', status: 'ACTIVE' }] }) }) };
  const s = seed(ctx.db);
  await s.user('root', { admin: true });
  await s.user('boss');
  await s.user('mem');
  await s.user('ann');
  await s.entity('acme', 'boss');
  await s.member('acme', 'boss', 'admin');
  await s.member('acme', 'mem');
  await s.project('p1', 'acme', 'boss');
  await s.share('project', 'p1', 'boss', 'owner');
  await ctx.db.insertInto('identity_providers').values({ id: 'g', kind: 'google', name: 'G', issuer: GOOGLE, client_id: 'c', client_secret_enc: 'x', enabled: 1, created_at: now() }).execute();
  await ctx.db.insertInto('identities').values({ id: 'i-ann', user_id: 'ann', provider_id: 'g', issuer: GOOGLE, subject: 'ann', email: 'ann@corp.com', created_at: now() }).execute();
  return { ctx, s };
}
const audits = (ctx: Ctx, a: string) => ctx.db.selectFrom('audit_events').select('action').where('action', '=', a).execute();

describe('group grants', () => {
  it('entity admin grants a group on the entity at member; it syncs right away; group email lowercased', async () => {
    const { ctx } = await setup();
    const { id } = await createGroupGrant(ctx, { userId: 'boss' }, { scope: 'entity', targetId: 'acme', groupEmail: ' ENG@corp.com ' });
    const [g] = await listGroupGrants(ctx, { userId: 'boss' }, { scope: 'entity', id: 'acme' });
    expect(g).toMatchObject({ id, groupEmail: 'eng@corp.com', role: 'member', memberCount: 1, lastError: null });
    expect(g.lastSyncedAt).not.toBeNull();
    expect(await ctx.db.selectFrom('entity_members').select(['role', 'source']).where('user_id', '=', 'ann').executeTakeFirst()).toEqual({ role: 'member', source: `group:${id}` });
    expect(await audits(ctx, 'group_grant.created')).toHaveLength(1);
  });

  it('project owner grants a group at viewer; raises it to editor; owner and entity roles refused', async () => {
    const { ctx } = await setup();
    const { id } = await createGroupGrant(ctx, { userId: 'boss' }, { scope: 'project', targetId: 'p1', groupEmail: 'eng@corp.com' });
    const role = async () => (await ctx.db.selectFrom('share_members').select('role').where('user_id', '=', 'ann').executeTakeFirstOrThrow()).role;
    expect(await role()).toBe('viewer');
    await setGroupGrantRole(ctx, { userId: 'boss' }, id, 'editor');
    expect(await role()).toBe('editor');
    await expect(setGroupGrantRole(ctx, { userId: 'boss' }, id, 'owner')).rejects.toThrow(/role/);
    await expect(setGroupGrantRole(ctx, { userId: 'boss' }, id, 'admin')).rejects.toThrow(/role/);
    expect(await audits(ctx, 'group_grant.role_changed')).toHaveLength(1);
  });

  it('who may manage: members, non-owners and API tokens cannot', async () => {
    const { ctx } = await setup();
    await expect(createGroupGrant(ctx, { userId: 'mem' }, { scope: 'entity', targetId: 'acme', groupEmail: 'eng@corp.com' })).rejects.toThrow(/admins/);
    await expect(createGroupGrant(ctx, { userId: 'mem' }, { scope: 'project', targetId: 'p1', groupEmail: 'eng@corp.com' })).rejects.toThrow();
    await expect(createGroupGrant(ctx, { userId: 'boss', tokenId: 't' }, { scope: 'entity', targetId: 'acme', groupEmail: 'eng@corp.com' })).rejects.toThrow(/token/i);
    const { id } = await createGroupGrant(ctx, { userId: 'boss' }, { scope: 'entity', targetId: 'acme', groupEmail: 'eng@corp.com' });
    await expect(setGroupGrantRole(ctx, { userId: 'mem' }, id, 'admin')).rejects.toThrow();
    await expect(deleteGroupGrant(ctx, { userId: 'mem' }, id)).rejects.toThrow();
  });

  it('not configured, unknown group, duplicate', async () => {
    const off = await setup(false);
    await expect(createGroupGrant(off.ctx, { userId: 'boss' }, { scope: 'entity', targetId: 'acme', groupEmail: 'eng@corp.com' })).rejects.toThrow('Google group sync is not configured');
    const { ctx } = await setup();
    await expect(createGroupGrant(ctx, { userId: 'boss' }, { scope: 'entity', targetId: 'acme', groupEmail: 'nope@corp.com' })).rejects.toThrow('No Google group with that address');
    await createGroupGrant(ctx, { userId: 'boss' }, { scope: 'entity', targetId: 'acme', groupEmail: 'eng@corp.com' });
    await expect(createGroupGrant(ctx, { userId: 'boss' }, { scope: 'entity', targetId: 'acme', groupEmail: 'eng@corp.com' })).rejects.toThrow(/already/);
  });

  it('delete removes the grant and its group-sourced rows; audited', async () => {
    const { ctx } = await setup();
    const { id } = await createGroupGrant(ctx, { userId: 'boss' }, { scope: 'project', targetId: 'p1', groupEmail: 'eng@corp.com' });
    await deleteGroupGrant(ctx, { userId: 'boss' }, id);
    expect(await ctx.db.selectFrom('share_members').select('user_id').where('user_id', '=', 'ann').execute()).toEqual([]);
    expect(await ctx.db.selectFrom('group_grants').select('id').execute()).toEqual([]);
    expect(await audits(ctx, 'group_grant.deleted')).toHaveLength(1);
  });
});

describe('group grants: Google errors', () => {
  it('a Directory failure while checking the group becomes a clear message', async () => {
    const { ctx } = await setup();
    const c: Ctx = { ...ctx, directory: fakeDirectory({}, { failOn: () => true }) };
    await expect(createGroupGrant(c, { userId: 'boss' }, { scope: 'entity', targetId: 'acme', groupEmail: 'eng@corp.com' })).rejects.toThrow(/Couldn’t check the group with Google: fake directory failure/);
  });
});

describe('linked domains', () => {
  it('instance admins only; normalizes; refuses consumer domains; audited', async () => {
    const { ctx } = await setup();
    await expect(linkDomain(ctx, { userId: 'boss' }, 'acme', 'corp.com')).rejects.toThrow(/instance admins/);
    await linkDomain(ctx, { userId: 'root' }, 'acme', ' @Corp.COM ');
    expect(await listDomains(ctx, { userId: 'boss' }, 'acme')).toEqual(['corp.com']);
    await expect(listDomains(ctx, { userId: 'mem' }, 'acme')).rejects.toThrow();
    for (const d of ['gmail.com', 'googlemail.com', 'not a domain']) await expect(linkDomain(ctx, { userId: 'root' }, 'acme', d)).rejects.toThrow();
    expect(await audits(ctx, 'entity.domain_linked')).toHaveLength(1);
  });

  it('unlink removes domain-sourced members at that domain (owner shares downgraded), keeps direct ones', async () => {
    const { ctx, s } = await setup();
    await linkDomain(ctx, { userId: 'root' }, 'acme', 'corp.com');
    await ctx.db.insertInto('users').values({ id: 'dee', email: 'dee@corp.com', name: 'dee', status: 'active', is_instance_admin: 0, created_at: now() }).execute();
    await ctx.db.insertInto('entity_members').values({ entity_id: 'acme', user_id: 'dee', role: 'member', source: 'domain', created_at: now() }).execute();
    await s.project('p2', 'acme', 'dee');
    await s.share('project', 'p2', 'dee', 'owner');
    await unlinkDomain(ctx, { userId: 'root' }, 'acme', 'corp.com');
    expect(await ctx.db.selectFrom('entity_members').select('user_id').where('user_id', '=', 'dee').execute()).toEqual([]);
    expect((await ctx.db.selectFrom('share_members').select('role').where('user_id', '=', 'dee').executeTakeFirstOrThrow()).role).toBe('editor');
    expect(await ctx.db.selectFrom('entity_members').select('user_id').where('user_id', '=', 'mem').execute()).toHaveLength(1);
    expect(await audits(ctx, 'entity.domain_unlinked')).toHaveLength(1);
  });

  it('audit: unlink also removes domain members whose account email differs from their Google email; another linked domain keeps its own', async () => {
    const { ctx } = await setup();
    await linkDomain(ctx, { userId: 'root' }, 'acme', 'corp.com');
    await linkDomain(ctx, { userId: 'root' }, 'acme', 'corp2.com');
    for (const [id, email, gmail] of [['pat', 'pat@personal.example', 'pat@corp.com'], ['kim', 'kim@personal.example', 'kim@corp2.com']]) {
      await ctx.db.insertInto('users').values({ id, email, name: id, status: 'active', is_instance_admin: 0, created_at: now() }).execute();
      await ctx.db.insertInto('identities').values({ id: `i-${id}`, user_id: id, provider_id: 'g', issuer: GOOGLE, subject: id, email: gmail, created_at: now() }).execute();
      await ctx.db.insertInto('entity_members').values({ entity_id: 'acme', user_id: id, role: 'member', source: 'domain', created_at: now() }).execute();
    }
    await unlinkDomain(ctx, { userId: 'root' }, 'acme', 'corp.com');
    const left = (await ctx.db.selectFrom('entity_members').select('user_id').where('source', '=', 'domain').execute()).map((r) => r.user_id);
    expect(left).toEqual(['kim']);
  });

  it('removeEntityMember still downgrades owner shares (helper extraction)', async () => {
    const { ctx, s } = await setup();
    await s.project('p3', 'acme', 'mem');
    await s.share('project', 'p3', 'mem', 'owner');
    await removeEntityMember(ctx, { userId: 'boss' }, 'acme', 'mem');
    expect((await ctx.db.selectFrom('share_members').select('role').where('user_id', '=', 'mem').executeTakeFirstOrThrow()).role).toBe('editor');
  });
});

describe('artifact grants inside a project', () => {
  it('project owner grants a group on an in-project artifact', async () => {
    const { ctx, s } = await setup();
    await s.artifact('a-in', 'acme', 'p1', 'boss');
    await createGroupGrant(ctx, { userId: 'boss' }, { scope: 'artifact', targetId: 'a-in', groupEmail: 'eng@corp.com' });
    expect((await listGroupGrants(ctx, { userId: 'boss' }, { scope: 'artifact', id: 'a-in' })).length).toBe(1);
  });
});

describe('review fixes', () => {
  it('I-5: moving a loose artifact into a project keeps its group grants; gc purge drops them', async () => {
    const { ctx, s } = await setup();
    await s.artifact('a1', 'acme', null, 'boss');
    await s.share('artifact', 'a1', 'boss', 'owner');
    await createGroupGrant(ctx, { userId: 'boss' }, { scope: 'artifact', targetId: 'a1', groupEmail: 'eng@corp.com' });
    const { moveArtifact } = await import('@/domain/artifacts');
    await moveArtifact(ctx, { userId: 'boss' }, { artifactId: 'a1', toProjectId: 'p1' });
    expect(await ctx.db.selectFrom('group_grants').select('target_id').execute()).toEqual([{ target_id: 'a1' }]);
    await ctx.db.deleteFrom('group_grants').execute();
    await s.artifact('a2', 'acme', null, 'boss');
    await s.share('artifact', 'a2', 'boss', 'owner');
    await createGroupGrant(ctx, { userId: 'boss' }, { scope: 'artifact', targetId: 'a2', groupEmail: 'eng@corp.com' });
    await ctx.db.updateTable('artifacts').set({ deleted_at: new Date(Date.now() - 40 * 86400e3).toISOString() }).where('id', '=', 'a2').execute();
    const { runGc } = await import('@/jobs/gc');
    await runGc(ctx);
    expect(await ctx.db.selectFrom('group_grants').select('id').execute()).toEqual([]);
  });

  it('I-6: removing a member who has access through a group or domain is refused with a reason', async () => {
    const { ctx } = await setup();
    await createGroupGrant(ctx, { userId: 'boss' }, { scope: 'project', targetId: 'p1', groupEmail: 'eng@corp.com' });
    await createGroupGrant(ctx, { userId: 'boss' }, { scope: 'entity', targetId: 'acme', groupEmail: 'eng@corp.com' });
    const { removeShareMember } = await import('@/domain/sharing');
    await expect(removeShareMember(ctx, { userId: 'boss' }, { type: 'project', id: 'p1' }, 'ann')).rejects.toThrow(/through the Google group eng@corp.com/);
    await expect(removeEntityMember(ctx, { userId: 'boss' }, 'acme', 'ann')).rejects.toThrow(/through the Google group eng@corp.com/);
    await ctx.db.insertInto('users').values({ id: 'dee', email: 'dee@corp.com', name: 'dee', status: 'active', is_instance_admin: 0, created_at: now() }).execute();
    await ctx.db.insertInto('entity_members').values({ entity_id: 'acme', user_id: 'dee', role: 'member', source: 'domain', created_at: now() }).execute();
    await expect(removeEntityMember(ctx, { userId: 'boss' }, 'acme', 'dee')).rejects.toThrow(/linked domain/);
  });
});
