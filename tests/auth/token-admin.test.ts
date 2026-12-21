import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { authenticateBearer, canCreateTokens, createApiToken, listApiTokens, revokeApiToken, setTokenPermission } from '@/auth/tokens';
import { Forbidden, NotFound } from '@/domain/errors';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  await s.user('admin', { admin: true });
  await s.user('u');
  await s.user('other');
});
afterEach(async () => cleanup());

const admin = { userId: 'admin' };
const u = { userId: 'u' };
const auditActions = async () => (await ctx.db.selectFrom('audit_events').select('action').execute()).map((r) => r.action);

describe('token administration', () => {
  it('instance admin lists and revokes another user\'s token', async () => {
    const { id, token } = await createApiToken(ctx, u, { name: 'laptop', scope: 'write' });
    expect((await listApiTokens(ctx, admin, 'u')).map((t) => t.id)).toEqual([id]);
    await revokeApiToken(ctx, admin, id);
    expect(await authenticateBearer(ctx, `Bearer ${token}`)).toBeNull();
  });

  it('non-admins cannot see or revoke other users\' tokens', async () => {
    const { id } = await createApiToken(ctx, u, { name: 'laptop', scope: 'write' });
    await expect(listApiTokens(ctx, { userId: 'other' }, 'u')).rejects.toBeInstanceOf(Forbidden);
    await expect(revokeApiToken(ctx, { userId: 'other' }, id)).rejects.toBeInstanceOf(NotFound);
  });

  it('an admin acting through an API token cannot revoke others\' tokens', async () => {
    const { id } = await createApiToken(ctx, u, { name: 'laptop', scope: 'write' });
    await expect(revokeApiToken(ctx, { userId: 'admin', tokenId: 't' }, id)).rejects.toBeInstanceOf(NotFound);
  });

  it('forbidding tokens blocks creation and revokes live tokens; allowing restores creation', async () => {
    const { token } = await createApiToken(ctx, u, { name: 'laptop', scope: 'write' });
    await setTokenPermission(ctx, admin, 'u', false);
    expect(await canCreateTokens(ctx, 'u')).toBe(false);
    expect(await authenticateBearer(ctx, `Bearer ${token}`)).toBeNull();
    await expect(createApiToken(ctx, u, { name: 'again', scope: 'read' })).rejects.toBeInstanceOf(Forbidden);
    await setTokenPermission(ctx, admin, 'u', true);
    await expect(createApiToken(ctx, u, { name: 'again', scope: 'read' })).resolves.toHaveProperty('token');
    expect(await auditActions()).toEqual(expect.arrayContaining(['user.tokens_forbidden', 'user.tokens_allowed']));
  });

  it('only instance admins change the permission', async () => {
    await expect(setTokenPermission(ctx, u, 'other', false)).rejects.toBeInstanceOf(Forbidden);
    await expect(setTokenPermission(ctx, admin, 'missing', false)).rejects.toBeInstanceOf(NotFound);
  });

  it('the CLI (SYSTEM) can still mint for a user with tokens off', async () => {
    await setTokenPermission(ctx, admin, 'u', false);
    const { SYSTEM } = await import('@/domain/ctx');
    await expect(createApiToken(ctx, SYSTEM, { name: 'ops', scope: 'read', userId: 'u' })).resolves.toHaveProperty('token');
  });
});
