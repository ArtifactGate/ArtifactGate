import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { admitLogin } from '@/auth/admission';
import { authenticateBearer, createApiToken, revokeApiToken, rotateApiToken, setTokenPermission } from '@/auth/tokens';
import { createServiceAccount, createServiceToken, listServiceAccounts, setServiceAccountActive } from '@/domain/service-accounts';
import { publishArtifact } from '@/domain/artifacts';
import { setShareMember } from '@/domain/sharing';
import { Forbidden, InvalidInput, NotFound } from '@/domain/errors';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  for (const u of ['boss', 'mem', 'other']) await s.user(u);
  await s.user('root', { admin: true });
  await s.entity('acme', 'boss');
  await s.member('acme', 'boss', 'admin');
  await s.member('acme', 'mem');
  await s.entity('else', 'other');
  await s.member('else', 'other', 'admin');
  await s.project('p1', 'acme', 'boss');
  await s.share('project', 'p1', 'boss', 'owner');
  await s.project('px', 'else', 'other');
});
afterEach(async () => cleanup());

const boss = { userId: 'boss' };

describe('service accounts', () => {
  it('entity admins create them; they act through tokens narrowed to their entity, with access shared like a person', async () => {
    await expect(createServiceAccount(ctx, { userId: 'mem' }, { entityId: 'acme', name: 'CI' })).rejects.toBeInstanceOf(Forbidden);
    await expect(createServiceAccount(ctx, { userId: 'other' }, { entityId: 'acme', name: 'CI' })).rejects.toBeInstanceOf(NotFound);
    const svc = await createServiceAccount(ctx, boss, { entityId: 'acme', name: 'CI bot' });
    expect(svc.email).toMatch(/^svc-[0-9a-f]{16}@service\.invalid$/);
    const { token } = await createServiceToken(ctx, boss, { serviceId: svc.id, name: 'github', scope: 'write', projectId: 'p1' });
    const actor = (await authenticateBearer(ctx, `Bearer ${token}`))!;
    expect(actor).toMatchObject({ userId: svc.id, tokenEntityId: 'acme', tokenProjectId: 'p1', tokenScope: 'write' });
    // No share yet: it can't publish into p1. Share p1 with it like with a person, then it can.
    const pub = () => publishArtifact(ctx, actor, { entityId: 'acme', projectId: 'p1', title: 'build report', kind: 'markdown', files: [{ path: 'index.md', content: '# ok', encoding: 'utf8' }] });
    await expect(pub()).rejects.toBeInstanceOf(NotFound);
    await setShareMember(ctx, boss, { type: 'project', id: 'p1' }, svc.id, 'editor');
    expect((await pub()).artifact.title).toBe('build report');
    // Projects of other entities can't be named.
    await expect(createServiceToken(ctx, boss, { serviceId: svc.id, name: 'x', scope: 'read', projectId: 'px' })).rejects.toBeInstanceOf(NotFound);
    const [listed] = await listServiceAccounts(ctx, boss, 'acme');
    expect(listed).toMatchObject({ id: svc.id, name: 'CI bot', status: 'active', tokens: [{ name: 'github', scope: 'write', projectName: 'p1' }] });
  });

  it('cannot mint tokens itself, never signs in, and deactivating revokes its tokens', async () => {
    const svc = await createServiceAccount(ctx, boss, { entityId: 'acme', name: 'Bot' });
    await expect(createApiToken(ctx, { userId: svc.id }, { name: 'self', scope: 'write' })).rejects.toBeInstanceOf(Forbidden);
    const r = await admitLogin(ctx, { idpId: 'x', claims: { iss: 'https://idp.example.com', sub: 's1', email: svc.email, emailVerified: true } });
    expect(r).toMatchObject({ refused: expect.any(String) });
    const { token } = await createServiceToken(ctx, boss, { serviceId: svc.id, name: 't', scope: 'read' });
    await setServiceAccountActive(ctx, boss, svc.id, false);
    expect(await authenticateBearer(ctx, `Bearer ${token}`)).toBeNull();
    await expect(createServiceToken(ctx, boss, { serviceId: svc.id, name: 't2', scope: 'read' })).rejects.toBeInstanceOf(InvalidInput);
    await expect(setServiceAccountActive(ctx, { userId: 'other' }, svc.id, true)).rejects.toBeInstanceOf(NotFound);
    const { addEntityMember, removeEntityMember } = await import('@/domain/entities');
    await expect(addEntityMember(ctx, boss, 'acme', svc.id, 'admin')).rejects.toThrow(/can't be entity admins/);
    await expect(removeEntityMember(ctx, boss, 'acme', svc.id)).rejects.toThrow(/service account/);
  });
});

describe('instance admin decisions on a service account', () => {
  it('deactivation or tokens-off by an instance admin locks out the entity admins until an instance admin undoes it', async () => {
    const { deactivateUser, reactivateUser } = await import('@/domain/users');
    const svc = await createServiceAccount(ctx, boss, { entityId: 'acme', name: 'Bot' });
    const st = await createServiceToken(ctx, boss, { serviceId: svc.id, name: 't', scope: 'read' });
    // Instance admins may rotate service tokens (not personal ones).
    const r = await rotateApiToken(ctx, { userId: 'root' }, st.id);
    await deactivateUser(ctx, { userId: 'root' }, svc.id);
    expect(await authenticateBearer(ctx, `Bearer ${r.token}`)).toBeNull();
    await expect(setServiceAccountActive(ctx, boss, svc.id, true)).rejects.toBeInstanceOf(Forbidden);
    await reactivateUser(ctx, { userId: 'root' }, svc.id);
    await createServiceToken(ctx, boss, { serviceId: svc.id, name: 't2', scope: 'read' });

    await setTokenPermission(ctx, { userId: 'root' }, svc.id, false);
    await expect(createServiceToken(ctx, boss, { serviceId: svc.id, name: 't3', scope: 'read' })).rejects.toBeInstanceOf(Forbidden);
    await setTokenPermission(ctx, { userId: 'root' }, svc.id, true);
    await createServiceToken(ctx, boss, { serviceId: svc.id, name: 't3', scope: 'read' });
  });

  it('never gets a password: no admin reset link, no forgot-password mail', async () => {
    const { adminResetLink, requestPasswordReset } = await import('@/auth/password-reset');
    const svc = await createServiceAccount(ctx, boss, { entityId: 'acme', name: 'Bot' });
    await expect(adminResetLink(ctx, { userId: 'root' }, svc.id)).rejects.toBeInstanceOf(InvalidInput);
    await requestPasswordReset(ctx, { email: svc.email, ip: null });
    expect(await ctx.db.selectFrom('auth_tokens').select('user_id').where('user_id', '=', svc.id).execute()).toEqual([]);
  });
});

describe('token rotation', () => {
  it('replaces a token with the same settings and revokes the old one; owner, instance admin or the service entity admin', async () => {
    const mine = await createApiToken(ctx, { userId: 'mem' }, { name: 'laptop', scope: 'read', entityId: 'acme' });
    const rotated = await rotateApiToken(ctx, { userId: 'mem' }, mine.id);
    expect(await authenticateBearer(ctx, `Bearer ${mine.token}`)).toBeNull();
    expect(await authenticateBearer(ctx, `Bearer ${rotated.token}`)).toMatchObject({ userId: 'mem', tokenScope: 'read', tokenEntityId: 'acme' });
    await expect(rotateApiToken(ctx, { userId: 'mem' }, mine.id)).rejects.toThrow(/revoked/);
    await expect(rotateApiToken(ctx, { userId: 'other' }, rotated.id)).rejects.toBeInstanceOf(NotFound); // not theirs
    await expect(rotateApiToken(ctx, { userId: 'root' }, rotated.id)).rejects.toBeInstanceOf(NotFound); // admins revoke, never take over
    const p = await createApiToken(ctx, { userId: 'boss' }, { name: 'proj', scope: 'write', projectId: 'p1' });
    expect(await authenticateBearer(ctx, `Bearer ${p.token}`)).toMatchObject({ tokenEntityId: 'acme', tokenProjectId: 'p1' });
    await expect(rotateApiToken(ctx, { userId: 'mem', tokenId: 't', tokenScope: 'write' }, rotated.id)).rejects.toBeInstanceOf(NotFound); // never via a token

    const svc = await createServiceAccount(ctx, boss, { entityId: 'acme', name: 'CI' });
    const st = await createServiceToken(ctx, boss, { serviceId: svc.id, name: 'ci', scope: 'write' });
    expect((await rotateApiToken(ctx, boss, st.id)).token).toMatch(/^ag_/);
    await expect(revokeApiToken(ctx, { userId: 'other' }, st.id)).rejects.toBeInstanceOf(NotFound);

    // Tokens turned off for a person: rotation can't mint one either.
    const t2 = await createApiToken(ctx, { userId: 'boss' }, { name: 'b', scope: 'read' });
    await setTokenPermission(ctx, { userId: 'root' }, 'boss', false);
    await setTokenPermission(ctx, { userId: 'root' }, 'boss', true);
    const t3 = await createApiToken(ctx, { userId: 'boss' }, { name: 'c', scope: 'read' });
    await ctx.db.updateTable('users').set({ can_create_tokens: 0 }).where('id', '=', 'boss').execute();
    await expect(rotateApiToken(ctx, boss, t3.id)).rejects.toBeInstanceOf(Forbidden);
    void t2;
  });
});
