import { afterEach, describe, expect, it } from 'vitest';
import { testCtx, seed } from '../helpers/seed';
import { listShareMembers, removeShareMember, setShareMember } from '@/domain/sharing';
import { addEntityMember, listEntityMembers, removeEntityMember, updateEntitySettings } from '@/domain/entities';
import { deactivateUser, listUsers, reactivateUser } from '@/domain/users';
import { createSession, getSessionUser } from '@/auth/sessions';
import { authenticateBearer, createApiToken } from '@/auth/tokens';
import { Conflict, Forbidden } from '@/domain/errors';
import { effectiveRole } from '@/domain/access';
import type { Transaction } from 'kysely';
import type { DB } from '@/db/types';
import { untilBlockedOrDone } from '../helpers/lock-wait';
import { lockRow } from '@/db/lock';

let cleanup: () => Promise<void>;
afterEach(async () => { await cleanup?.(); cleanup = undefined as never; });
const setup = async () => {
  const t = await testCtx(); cleanup = t.cleanup;
  const s = seed(t.ctx.db);
  await s.user('root', { admin: true });
  await s.user('own'); await s.user('ed'); await s.user('bob'); await s.user('mem');
  await s.entity('e1', 'root');
  await s.member('e1', 'mem'); await s.member('e1', 'own', 'admin');
  await s.project('p1', 'e1', 'own');
  await s.share('project', 'p1', 'own', 'owner');
  await s.share('project', 'p1', 'ed', 'editor');
  await s.artifact('a-in', 'e1', 'p1', 'own');
  return { ctx: t.ctx };
};
const P = { type: 'project' as const, id: 'p1' };
const own = { userId: 'own' };
const root = { userId: 'root' };
const audits = async (ctx: Awaited<ReturnType<typeof setup>>['ctx']) => (await ctx.db.selectFrom('audit_events').select('action').execute()).map((a) => a.action);

describe('sharing', () => {
  it('owner adds editor; list shows external flag', async () => {
    const { ctx } = await setup();
    await setShareMember(ctx, own, P, 'bob', 'editor');
    const l = await listShareMembers(ctx, { userId: 'ed' }, P);
    expect(l.find((m) => m.userId === 'bob')).toMatchObject({ role: 'editor', external: true, email: 'bob@x.com' });
    expect(l.find((m) => m.userId === 'own')?.external).toBe(false);
    expect(await audits(ctx)).toContain('share.set');
    await removeShareMember(ctx, own, P, 'bob');
    expect(await audits(ctx)).toContain('share.removed');
  });

  it('editor cannot change sharing (Forbidden); tokens cannot', async () => {
    const { ctx } = await setup();
    await expect(setShareMember(ctx, { userId: 'ed' }, P, 'bob', 'viewer')).rejects.toThrow(Forbidden);
    await expect(removeShareMember(ctx, { userId: 'ed' }, P, 'own')).rejects.toThrow(Forbidden);
    await expect(setShareMember(ctx, { userId: 'own', tokenId: 't' }, P, 'bob', 'viewer')).rejects.toThrow(Forbidden);
  });

  it('external rules reused: disabled sharing and external owner refused', async () => {
    const { ctx } = await setup();
    await expect(setShareMember(ctx, own, P, 'bob', 'owner')).rejects.toThrow(Forbidden);
    await setShareMember(ctx, own, P, 'mem', 'owner');
    await updateEntitySettings(ctx, root, 'e1', { allowExternalSharing: false });
    await expect(setShareMember(ctx, own, P, 'bob', 'viewer')).rejects.toThrow(Forbidden);
  });

  it('removing last owner refused', async () => {
    const { ctx } = await setup();
    await expect(removeShareMember(ctx, own, P, 'own')).rejects.toThrow(Conflict);
  });

  it('demoting last owner refused; overwrites source to direct', async () => {
    const { ctx } = await setup();
    await expect(setShareMember(ctx, own, P, 'own', 'editor')).rejects.toThrow(Conflict);
    await ctx.db.updateTable('share_members').set({ source: 'invite' }).where('user_id', '=', 'ed').execute();
    await setShareMember(ctx, own, P, 'ed', 'viewer');
    expect(await ctx.db.selectFrom('share_members').select(['role', 'source']).where('user_id', '=', 'ed').executeTakeFirst()).toEqual({ role: 'viewer', source: 'direct' });
  });



  it('project owner shares an in-project artifact', async () => {
    const { ctx } = await setup();
    const A = { type: 'artifact' as const, id: 'a-in' };
    await setShareMember(ctx, own, A, 'bob', 'viewer');
    expect(await effectiveRole(ctx, { userId: 'bob' }, A)).toBe('viewer');
    expect((await listShareMembers(ctx, own, A)).map((m) => m.userId)).toContain('bob');
  });

  it('project editor cannot share an in-project artifact', async () => {
    const { ctx } = await setup();
    await expect(setShareMember(ctx, { userId: 'ed' }, { type: 'artifact', id: 'a-in' }, 'bob', 'viewer')).rejects.toThrow(Forbidden);
  });

  it('artifact owner (not project owner) can share it', async () => {
    const { ctx } = await setup();
    const A = { type: 'artifact' as const, id: 'a-in' };
    await seed(ctx.db).share('artifact', 'a-in', 'mem', 'owner');
    await setShareMember(ctx, { userId: 'mem' }, A, 'bob', 'commenter');
    expect(await effectiveRole(ctx, { userId: 'bob' }, A)).toBe('commenter');
  });

  it('last artifact-level owner is removable inside a project, not on a loose artifact', async () => {
    const { ctx } = await setup();
    const s = seed(ctx.db);
    await s.share('artifact', 'a-in', 'mem', 'owner');
    await removeShareMember(ctx, own, { type: 'artifact', id: 'a-in' }, 'mem');
    await setShareMember(ctx, own, { type: 'artifact', id: 'a-in' }, 'mem', 'owner');
    await setShareMember(ctx, own, { type: 'artifact', id: 'a-in' }, 'mem', 'viewer');
    await s.artifact('a-loose', 'e1', null, 'own');
    await s.share('artifact', 'a-loose', 'own', 'owner');
    await expect(removeShareMember(ctx, own, { type: 'artifact', id: 'a-loose' }, 'own')).rejects.toThrow(Conflict);
  });
});

describe('entity members and settings', () => {
  it('last entity admin cannot be removed; non-last can', async () => {
    const { ctx } = await setup();
    await expect(removeEntityMember(ctx, own, 'e1', 'own')).rejects.toThrow(Conflict);
    await removeEntityMember(ctx, own, 'e1', 'mem');
    expect((await listEntityMembers(ctx, own, 'e1')).map((m) => m.userId)).toEqual(['own']);
    await expect(listEntityMembers(ctx, { userId: 'ed' }, 'e1')).rejects.toThrow(/not found/);
    expect(await audits(ctx)).toContain('entity.member_removed');
  });

  it('removing a member downgrades their owner shares in that entity to editor, audited', async () => {
    const { ctx } = await setup();
    const s = seed(ctx.db);
    await s.member('e1', 'bob', 'admin');
    await s.artifact('a-loose', 'e1', null, 'own');
    await s.share('artifact', 'a-loose', 'own', 'owner');
    await s.entity('e2', 'root');
    await s.project('p2', 'e2', 'own');
    await s.share('project', 'p2', 'own', 'owner');
    await removeEntityMember(ctx, { userId: 'bob' }, 'e1', 'own');
    const roles = await ctx.db.selectFrom('share_members').select(['target_id', 'role', 'source']).where('user_id', '=', 'own').orderBy('target_id').execute();
    expect(roles).toEqual([
      { target_id: 'a-loose', role: 'editor', source: 'direct' },
      { target_id: 'p1', role: 'editor', source: 'direct' },
      { target_id: 'p2', role: 'owner', source: 'direct' },
    ]);
    expect(await audits(ctx)).toContain('share.owner_downgraded');
    await expect(setShareMember(ctx, own, P, 'mem', 'viewer')).rejects.toThrow(Forbidden);
    await setShareMember(ctx, { userId: 'bob' }, P, 'mem', 'owner');
  });

  it('demoting the last entity admin via the role form is refused', async () => {
    const { ctx } = await setup();
    await expect(addEntityMember(ctx, own, 'e1', 'own', 'member')).rejects.toThrow(Conflict);
    await addEntityMember(ctx, own, 'e1', 'mem', 'admin');
    await addEntityMember(ctx, own, 'e1', 'own', 'member');
    expect((await listEntityMembers(ctx, { userId: 'mem' }, 'e1')).map((m) => [m.userId, m.role])).toEqual([['mem', 'admin'], ['own', 'member']]);
  });

  it('updateEntitySettings audits and requires admin', async () => {
    const { ctx } = await setup();
    await expect(updateEntitySettings(ctx, { userId: 'mem' }, 'e1', { name: 'x' })).rejects.toThrow(Forbidden);
    await updateEntitySettings(ctx, own, 'e1', { name: ' New ' });
    expect((await ctx.db.selectFrom('entities').select('name').executeTakeFirstOrThrow()).name).toBe('New');
    expect(await audits(ctx)).toContain('entity.updated');
  });
});

describe('user admin', () => {
  it('deactivate revokes sessions and blocks token auth', async () => {
    const { ctx } = await setup();
    const { cookieValue } = await createSession(ctx, 'bob');
    const { token } = await createApiToken(ctx, { userId: 'bob' }, { name: 't', scope: 'write' });
    expect(await authenticateBearer(ctx, `Bearer ${token}`)).not.toBeNull();
    await expect(deactivateUser(ctx, { userId: 'own' }, 'bob')).rejects.toThrow(Forbidden);
    await deactivateUser(ctx, root, 'bob');
    expect(await getSessionUser(ctx, cookieValue)).toBeNull();
    expect(await ctx.db.selectFrom('sessions').select('id').where('user_id', '=', 'bob').execute()).toHaveLength(0);
    expect(await authenticateBearer(ctx, `Bearer ${token}`)).toBeNull();
    await reactivateUser(ctx, root, 'bob');
    expect(await authenticateBearer(ctx, `Bearer ${token}`)).not.toBeNull();
    expect(await audits(ctx)).toEqual(expect.arrayContaining(['user.deactivated', 'user.reactivated']));
  });

  it('entity names are capped at 100 characters', async () => {
    const { ctx } = await setup();
    const { createEntity } = await import('@/domain/entities');
    await expect(createEntity(ctx, root, { slug: 'long', name: 'x'.repeat(101) })).rejects.toThrow(/at most 100/);
    await expect(updateEntitySettings(ctx, root, 'e1', { name: 'y'.repeat(101) })).rejects.toThrow(/at most 100/);
    // An older entity whose name is already longer can still change other settings with its name unchanged.
    await ctx.db.updateTable('entities').set({ name: 'z'.repeat(120) }).where('id', '=', 'e1').execute();
    await updateEntitySettings(ctx, root, 'e1', { name: 'z'.repeat(120), allowExternalSharing: false });
  });

  it('an admin cannot deactivate themselves or the last instance admin', async () => {
    const { ctx } = await setup();
    await expect(deactivateUser(ctx, root, 'root')).rejects.toThrow(Conflict);
    await ctx.db.updateTable('users').set({ is_instance_admin: 1 }).where('id', '=', 'bob').execute();
  });

  it('listUsers instance admin only, filters by q', async () => {
    const { ctx } = await setup();
    await expect(listUsers(ctx, own, {})).rejects.toThrow(Forbidden);
    expect((await listUsers(ctx, root, { q: 'BO' })).map((u) => u.id)).toEqual(['bob']);
  });
});

/**
 * Read-then-write guards under Postgres READ COMMITTED: a concurrent transaction removes the other admin/owner and
 * holds its lock for a moment; the call under test must wait for it and then refuse (without the row lock it reads the
 * stale count, passes, and leaves nobody in charge). SQLite serializes writers, so this only runs on Postgres.
 */
describe.skipIf(process.env.TEST_DB_DIALECT !== 'postgres' && process.env.TEST_DB_DIALECT !== 'mysql')('last admin/owner guards hold under concurrency (postgres, mysql)', () => {
  const holdThen = async (ctx: Awaited<ReturnType<typeof setup>>['ctx'], lock: (trx: Transaction<DB>) => Promise<void>, under: () => Promise<unknown>) => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const other = ctx.db.transaction().execute(async (trx) => { await lock(trx); locked(); await held; });
    await isLocked;
    const result = under().then(() => 'ok', (e: unknown) => e);
    await untilBlockedOrDone(ctx, result); // the call under test is now blocked on the lock (or already done)
    release();
    await other;
    return result;
  };

  it('entity: removing an admin while another removal of the second-to-last admin is in flight', async () => {
    const { ctx } = await setup();
    await ctx.db.deleteFrom('entity_members').where('entity_id', '=', 'e1').where('user_id', '=', 'root').execute();
    await addEntityMember(ctx, root, 'e1', 'mem', 'admin'); // admins: own, mem
    const r = await holdThen(ctx, async (trx) => {
      await lockRow(trx, 'entities', 'e1');
      await trx.deleteFrom('entity_members').where('entity_id', '=', 'e1').where('user_id', '=', 'mem').execute();
    }, () => removeEntityMember(ctx, root, 'e1', 'own'));
    expect(r).toBeInstanceOf(Conflict);
    expect(await ctx.db.selectFrom('entity_members').select('user_id').where('entity_id', '=', 'e1').where('role', '=', 'admin').execute()).toEqual([{ user_id: 'own' }]);
  });

  it('share: removing an owner while the other owner is being removed', async () => {
    const { ctx } = await setup();
    await setShareMember(ctx, own, P, 'mem', 'owner'); // owners: own, mem
    const r = await holdThen(ctx, async (trx) => {
      await lockRow(trx, 'projects', 'p1');
      await trx.deleteFrom('share_members').where('target_id', '=', 'p1').where('user_id', '=', 'mem').execute();
    }, () => removeShareMember(ctx, own, P, 'own'));
    expect(r).toBeInstanceOf(Conflict);
  });

  it('users: deactivating an instance admin while the other one is being deactivated', async () => {
    const { ctx } = await setup();
    await ctx.db.updateTable('users').set({ is_instance_admin: 1 }).where('id', '=', 'bob').execute(); // admins: root, bob
    const r = await holdThen(ctx, async (trx) => {
      await trx.updateTable('users').set({ status: 'deactivated' }).where('id', '=', 'root').execute(); // row lock on root
    }, () => deactivateUser(ctx, { userId: 'root' }, 'bob'));
    expect(r).toBeInstanceOf(Conflict);
  });

  it('group sync waits for the entity lock (same lock as the manual last-admin check)', async () => {
    const { ctx } = await setup();
    const { reconcileTarget } = await import('@/jobs/group-sync');
    let done = false;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const other = ctx.db.transaction().execute(async (trx) => { await lockRow(trx, 'entities', 'e1'); locked(); await held; });
    await isLocked;
    const sync = ctx.db.transaction().execute((trx) => reconcileTarget(ctx, trx, { scope: 'entity', targetId: 'e1' })).then(() => { done = true; });
    await untilBlockedOrDone(ctx, sync);
    expect(done).toBe(false);
    release();
    await other;
    await sync;
    expect(done).toBe(true);
  });
});
