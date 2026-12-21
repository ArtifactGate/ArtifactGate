import { afterEach, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import { testCtx, seed } from '../helpers/seed';
import { acceptInvite, acceptInvitesForEmail, assertGrantAllowed, createInvite, inviteStatusForUser, listInvites, revokeInvite } from '@/domain/invites';
import { Forbidden, InvalidInput } from '@/domain/errors';

let cleanup: () => Promise<void>;
afterEach(async () => { await cleanup?.(); cleanup = undefined as never; });
const setup = async () => {
  const t = await testCtx(); cleanup = t.cleanup;
  const s = seed(t.ctx.db);
  await s.user('root', { admin: true });
  await s.user('boss'); await s.user('ed'); await s.user('bob'); await s.user('mem');
  await s.entity('e1', 'root');
  await s.member('e1', 'boss', 'admin'); await s.member('e1', 'mem');
  await s.project('p1', 'e1', 'boss');
  await s.share('project', 'p1', 'ed', 'editor');
  await s.artifact('a-loose', 'e1', null, 'boss');
  await s.artifact('a-in', 'e1', 'p1', 'boss');
  return { ctx: t.ctx, s };
};
const tok = (url: string) => url.split('/invite/')[1];
const boss = { userId: 'boss' };

describe('invites', () => {
  it('owner invites viewer to project; accept grants share and audits', async () => {
    const { ctx } = await setup();
    const { url } = await createInvite(ctx, boss, { email: ' Bob@X.com ', scope: 'project', targetId: 'p1', role: 'viewer' });
    expect(url).toMatch(/^http:\/\/localhost:3000\/invite\/agi_/);
    const row = await ctx.db.selectFrom('invites').selectAll().executeTakeFirstOrThrow();
    expect(row.email).toBe('bob@x.com');
    expect(row.token_hash).not.toContain('agi_');
    expect(await listInvites(ctx, boss, { scope: 'project', id: 'p1' })).toHaveLength(1);
    await acceptInvite(ctx, 'bob', tok(url));
    const sm = await ctx.db.selectFrom('share_members').selectAll().where('user_id', '=', 'bob').executeTakeFirstOrThrow();
    expect(sm).toMatchObject({ target_type: 'project', target_id: 'p1', role: 'viewer', source: 'invite' });
    const acts = (await ctx.db.selectFrom('audit_events').select('action').execute()).map((a) => a.action);
    expect(acts).toEqual(expect.arrayContaining(['invite.created', 'invite.accepted']));
  });

  it('entity invite makes a member; artifact invites for loose and in-project artifacts', async () => {
    const { ctx } = await setup();
    const a = await createInvite(ctx, boss, { email: 'bob@x.com', scope: 'entity', targetId: 'e1', role: 'member' });
    await acceptInvite(ctx, 'bob', tok(a.url));
    expect(await ctx.db.selectFrom('entity_members').select('source').where('user_id', '=', 'bob').executeTakeFirst()).toEqual({ source: 'invite' });
    await createInvite(ctx, boss, { email: 'z@x.com', scope: 'artifact', targetId: 'a-in', role: 'viewer' });
    await createInvite(ctx, boss, { email: 'z@x.com', scope: 'artifact', targetId: 'a-loose', role: 'viewer' });
  });

  it('editor cannot invite (Forbidden); tokens cannot invite', async () => {
    const { ctx } = await setup();
    await expect(createInvite(ctx, { userId: 'ed' }, { email: 'bob@x.com', scope: 'project', targetId: 'p1', role: 'viewer' })).rejects.toThrow(Forbidden);
    await expect(createInvite(ctx, { userId: 'boss', tokenId: 't' }, { email: 'bob@x.com', scope: 'project', targetId: 'p1', role: 'viewer' })).rejects.toThrow(Forbidden);
  });

  it('external invite blocked when allow_external_sharing=0', async () => {
    const { ctx } = await setup();
    await ctx.db.updateTable('entities').set({ allow_external_sharing: 0 }).execute();
    await expect(createInvite(ctx, boss, { email: 'bob@x.com', scope: 'project', targetId: 'p1', role: 'viewer' })).rejects.toThrow(Forbidden);
    await createInvite(ctx, boss, { email: 'mem@x.com', scope: 'project', targetId: 'p1', role: 'owner' }); // member is fine
  });

  it('external owner invite refused; assertGrantAllowed rules', async () => {
    const { ctx } = await setup();
    await expect(createInvite(ctx, boss, { email: 'bob@x.com', scope: 'project', targetId: 'p1', role: 'owner' })).rejects.toThrow(Forbidden);
    await expect(assertGrantAllowed(ctx, ctx.db, { entityId: 'e1', userIsEntityMember: false, role: 'editor' })).resolves.toBeUndefined();
    await expect(assertGrantAllowed(ctx, ctx.db, { entityId: 'e1', userIsEntityMember: true, role: 'owner' })).resolves.toBeUndefined();
  });

  it('reused token refused', async () => {
    const { ctx } = await setup();
    const { url } = await createInvite(ctx, boss, { email: 'bob@x.com', scope: 'project', targetId: 'p1', role: 'viewer' });
    await acceptInvite(ctx, 'bob', tok(url));
    await expect(acceptInvite(ctx, 'bob', tok(url))).rejects.toThrow(/already been used/);
    await expect(acceptInvite(ctx, 'bob', 'agi_nope')).rejects.toThrow(InvalidInput);
  });

  it('concurrent accepts of one token: only one wins', async () => {
    const { ctx } = await setup();
    const { url } = await createInvite(ctx, boss, { email: 'bob@x.com', scope: 'project', targetId: 'p1', role: 'viewer' });
    const r = await Promise.allSettled([acceptInvite(ctx, 'bob', tok(url)), acceptInvite(ctx, 'bob', tok(url))]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
  });

  it('expired refused', async () => {
    const { ctx } = await setup();
    const { url } = await createInvite(ctx, boss, { email: 'bob@x.com', scope: 'project', targetId: 'p1', role: 'viewer' });
    await ctx.db.updateTable('invites').set({ expires_at: new Date(Date.now() - 1000).toISOString() }).execute();
    await expect(acceptInvite(ctx, 'bob', tok(url))).rejects.toThrow(/expired/);
    expect(await ctx.db.transaction().execute((trx) => acceptInvitesForEmail(ctx, trx, 'bob', 'bob@x.com'))).toBe(0);
  });

  it('email mismatch refused', async () => {
    const { ctx } = await setup();
    const { url } = await createInvite(ctx, boss, { email: 'bob@x.com', scope: 'project', targetId: 'p1', role: 'viewer' });
    await expect(acceptInvite(ctx, 'mem', tok(url))).rejects.toThrow(/different email address/);
  });

  it('accepting never downgrades existing editor to viewer', async () => {
    const { ctx } = await setup();
    const { url } = await createInvite(ctx, boss, { email: 'ed@x.com', scope: 'project', targetId: 'p1', role: 'viewer' });
    await acceptInvite(ctx, 'ed', tok(url));
    expect((await ctx.db.selectFrom('share_members').select('role').where('user_id', '=', 'ed').executeTakeFirstOrThrow()).role).toBe('editor');
    const up = await createInvite(ctx, boss, { email: 'ed@x.com', scope: 'project', targetId: 'p1', role: 'owner' }).catch(() => null);
    expect(up).toBeNull(); // ed is external: owner refused
  });

  it('acceptInvitesForEmail applies all pending in caller trx; revoke removes', async () => {
    const { ctx } = await setup();
    await createInvite(ctx, boss, { email: 'bob@x.com', scope: 'project', targetId: 'p1', role: 'viewer' });
    await createInvite(ctx, boss, { email: 'bob@x.com', scope: 'entity', targetId: 'e1', role: 'member' });
    const r = await createInvite(ctx, boss, { email: 'bob@x.com', scope: 'artifact', targetId: 'a-loose', role: 'editor' });
    await revokeInvite(ctx, boss, r.id);
    expect(await ctx.db.transaction().execute((trx) => acceptInvitesForEmail(ctx, trx, 'bob', 'BOB@x.com'))).toBe(2);
    expect(await ctx.db.selectFrom('share_members').select('target_id').where('user_id', '=', 'bob').execute()).toHaveLength(1);
    expect(crypto).toBeDefined();
  });

  it('owner invite refused at accept after member removed from entity', async () => {
    const { ctx } = await setup();
    const { url } = await createInvite(ctx, boss, { email: 'mem@x.com', scope: 'project', targetId: 'p1', role: 'owner' });
    await ctx.db.deleteFrom('entity_members').where('user_id', '=', 'mem').execute();
    await expect(acceptInvite(ctx, 'mem', tok(url))).rejects.toThrow(Forbidden);
    expect(await ctx.db.selectFrom('share_members').select('user_id').where('user_id', '=', 'mem').execute()).toHaveLength(0);
    expect((await ctx.db.selectFrom('invites').select('accepted_at').executeTakeFirstOrThrow()).accepted_at).toBeNull();
  });

  it('external invite refused at accept after allow_external_sharing turned off', async () => {
    const { ctx } = await setup();
    const { url } = await createInvite(ctx, boss, { email: 'bob@x.com', scope: 'project', targetId: 'p1', role: 'viewer' });
    await ctx.db.updateTable('entities').set({ allow_external_sharing: 0 }).execute();
    await expect(acceptInvite(ctx, 'bob', tok(url))).rejects.toThrow(/external sharing is disabled/);
    expect(await ctx.db.selectFrom('share_members').select('user_id').where('user_id', '=', 'bob').execute()).toHaveLength(0);
  });

  it('an instance admin who is not an entity member is not external: accepts with external sharing off, may own', async () => {
    const { ctx, s } = await setup();
    await s.user('iadm', { admin: true });
    await ctx.db.updateTable('entities').set({ allow_external_sharing: 0 }).execute();
    const { url } = await createInvite(ctx, boss, { email: 'iadm@x.com', scope: 'project', targetId: 'p1', role: 'owner' });
    await acceptInvite(ctx, 'iadm', tok(url));
    expect(await ctx.db.selectFrom('share_members').select('role').where('user_id', '=', 'iadm').executeTakeFirst()).toEqual({ role: 'owner' });
  });

  it('acceptInvitesForEmail skips a now-disallowed invite but applies the others', async () => {
    const { ctx } = await setup();
    await createInvite(ctx, boss, { email: 'bob@x.com', scope: 'project', targetId: 'p1', role: 'viewer' });
    await createInvite(ctx, boss, { email: 'bob@x.com', scope: 'entity', targetId: 'e1', role: 'member' });
    await ctx.db.updateTable('entities').set({ allow_external_sharing: 0 }).execute();
    expect(await ctx.db.transaction().execute((trx) => acceptInvitesForEmail(ctx, trx, 'bob', 'bob@x.com'))).toBe(1);
    expect(await ctx.db.selectFrom('share_members').select('user_id').where('user_id', '=', 'bob').execute()).toHaveLength(0);
    expect(await ctx.db.selectFrom('entity_members').select('user_id').where('user_id', '=', 'bob').execute()).toHaveLength(1);
    expect(await ctx.db.selectFrom('invites').select('id').where('accepted_at', 'is', null).execute()).toHaveLength(1);
  });

  it('inviteStatusForUser: accepted by me → target; by someone else / pending → not mine; unknown → null', async () => {
    const { ctx } = await setup();
    const p = await createInvite(ctx, boss, { email: 'bob@x.com', scope: 'project', targetId: 'p1', role: 'viewer' });
    const e = await createInvite(ctx, boss, { email: 'bob@x.com', scope: 'entity', targetId: 'e1', role: 'member' });
    expect(await inviteStatusForUser(ctx, 'bob', tok(p.url))).toEqual({ acceptedByMe: false });
    await acceptInvite(ctx, 'bob', tok(p.url));
    await acceptInvite(ctx, 'bob', tok(e.url));
    expect(await inviteStatusForUser(ctx, 'bob', tok(p.url))).toEqual({ acceptedByMe: true, scope: 'project', targetId: 'p1' });
    expect(await inviteStatusForUser(ctx, 'bob', tok(e.url))).toEqual({ acceptedByMe: true, scope: 'entity', targetId: 'e1', entitySlug: 'e1' });
    expect(await inviteStatusForUser(ctx, 'ed', tok(p.url))).toEqual({ acceptedByMe: false });
    expect(await inviteStatusForUser(ctx, 'bob', 'agi_nope')).toBeNull();
  });
});
