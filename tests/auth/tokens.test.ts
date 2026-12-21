import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import type { Ctx } from '@/domain/ctx';
import { authenticateBearer, createApiToken, listApiTokens, revokeApiToken } from '@/auth/tokens';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  await s.user('u');
  await s.user('other');
  await s.entity('e1', 'u');
  await s.member('e1', 'u', 'admin');
});
afterEach(async () => cleanup());

const lastUsed = async (id: string) => (await ctx.db.selectFrom('api_tokens').select('last_used_at').where('id', '=', id).executeTakeFirstOrThrow()).last_used_at;

describe('api tokens', () => {
  it('token format ag_ + 43 base64url chars', async () => {
    const { token } = await createApiToken(ctx, { userId: 'u' }, { name: 'laptop', scope: 'write' });
    expect(token).toMatch(/^ag_[A-Za-z0-9_-]{43}$/);
  });

  it('db stores only sha256', async () => {
    const { id, token } = await createApiToken(ctx, { userId: 'u' }, { name: 'laptop', scope: 'write' });
    const row = await ctx.db.selectFrom('api_tokens').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
    expect(row.token_hash).toBe(crypto.createHash('sha256').update(token).digest('hex'));
    expect(JSON.stringify(row)).not.toContain(token);
  });

  it('valid token → actor with scope and narrowing', async () => {
    const { id, token } = await createApiToken(ctx, { userId: 'u' }, { name: 'ci', scope: 'read', entityId: 'e1' });
    const actor = await authenticateBearer(ctx, `Bearer ${token}`, '1.2.3.4');
    expect(actor).toEqual({ userId: 'u', tokenId: id, tokenScope: 'read', tokenEntityId: 'e1', tokenProjectId: undefined, ip: '1.2.3.4' });
    expect(await lastUsed(id)).not.toBeNull();
  });

  it('revoked → null', async () => {
    const { id, token } = await createApiToken(ctx, { userId: 'u' }, { name: 'x', scope: 'write' });
    await revokeApiToken(ctx, { userId: 'u' }, id);
    expect(await authenticateBearer(ctx, `Bearer ${token}`)).toBeNull();
  });

  it('other user cannot revoke my token', async () => {
    const { id, token } = await createApiToken(ctx, { userId: 'u' }, { name: 'x', scope: 'write' });
    await expect(revokeApiToken(ctx, { userId: 'other' }, id)).rejects.toThrow(/not found/);
    expect(await authenticateBearer(ctx, `Bearer ${token}`)).not.toBeNull();
  });

  it('expired → null', async () => {
    const { token } = await createApiToken(ctx, { userId: 'u' }, { name: 'x', scope: 'write', expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect(await authenticateBearer(ctx, `Bearer ${token}`)).toBeNull();
  });

  it('deactivated user → null', async () => {
    const { token } = await createApiToken(ctx, { userId: 'u' }, { name: 'x', scope: 'write' });
    await ctx.db.updateTable('users').set({ status: 'deactivated' }).where('id', '=', 'u').execute();
    expect(await authenticateBearer(ctx, `Bearer ${token}`)).toBeNull();
  });

  it('malformed header → null', async () => {
    for (const h of [null, '', 'Bearer', 'Basic abc', 'Bearer ag_short', 'bearer  ', `Bearer ag_${'x'.repeat(43)}`]) {
      expect(await authenticateBearer(ctx, h)).toBeNull();
    }
  });

  it('last_used_at is written at most once a minute per token', async () => {
    const { id, token } = await createApiToken(ctx, { userId: 'u' }, { name: 'x', scope: 'write' });
    await authenticateBearer(ctx, `Bearer ${token}`);
    const first = await lastUsed(id);
    await authenticateBearer(ctx, `Bearer ${token}`);
    expect(await lastUsed(id)).toBe(first);
    const old = new Date(Date.now() - 61_000).toISOString();
    await ctx.db.updateTable('api_tokens').set({ last_used_at: old }).where('id', '=', id).execute();
    await authenticateBearer(ctx, `Bearer ${token}`);
    expect(await lastUsed(id)).not.toBe(old);
  });

  it('last_used_at unchanged on failure', async () => {
    const { id, token } = await createApiToken(ctx, { userId: 'u' }, { name: 'x', scope: 'write' });
    await revokeApiToken(ctx, { userId: 'u' }, id);
    await authenticateBearer(ctx, `Bearer ${token}`);
    expect(await lastUsed(id)).toBeNull();
  });

  it('writes token.created and token.revoked audit', async () => {
    const { id } = await createApiToken(ctx, { userId: 'u' }, { name: 'x', scope: 'write' });
    await revokeApiToken(ctx, { userId: 'u' }, id);
    const actions = (await ctx.db.selectFrom('audit_events').select('action').where('target_id', '=', id).orderBy('at').execute()).map((r) => r.action);
    expect(actions).toEqual(['token.created', 'token.revoked']);
  });

  it('listApiTokens: own tokens only, newest first, no hash', async () => {
    const a = await createApiToken(ctx, { userId: 'u' }, { name: 'one', scope: 'read', entityId: 'e1' });
    const b = await createApiToken(ctx, { userId: 'u' }, { name: 'two', scope: 'write' });
    await createApiToken(ctx, { userId: 'other' }, { name: 'theirs', scope: 'write' });
    await revokeApiToken(ctx, { userId: 'u' }, a.id);
    const list = await listApiTokens(ctx, { userId: 'u' });
    expect(list.map((t) => t.name).sort()).toEqual(['one', 'two']);
    expect(list.find((t) => t.id === a.id)).toMatchObject({ scope: 'read', entityId: 'e1', entitySlug: 'e1', revokedAt: expect.any(String) });
    expect(list.find((t) => t.id === b.id)).toMatchObject({ scope: 'write', entityId: null, revokedAt: null });
    expect(JSON.stringify(list)).not.toMatch(/token_hash|tokenHash/);
    expect(JSON.stringify(list)).not.toContain(a.token);
  });

  it('listApiTokens refuses token actors', async () => {
    await expect(listApiTokens(ctx, { userId: 'u', tokenId: 't' })).rejects.toThrow('tokens');
  });
});

describe('audit: token narrowing is checked', () => {
  it('a non-member cannot narrow a token to an entity (no token, no audit row in that entity)', async () => {
    await expect(createApiToken(ctx, { userId: 'other' }, { name: 'x', scope: 'read', entityId: 'e1' })).rejects.toThrow(/not found/i);
    expect(await ctx.db.selectFrom('api_tokens').select('id').execute()).toEqual([]);
    expect(await ctx.db.selectFrom('audit_events').select('id').where('entity_id', '=', 'e1').where('action', '=', 'token.created').execute()).toEqual([]);
  });
  it('projectId must be readable and inside entityId', async () => {
    const s = seed(ctx.db);
    await s.entity('e2', 'other');
    await s.project('p2', 'e2', 'other');
    await expect(createApiToken(ctx, { userId: 'u' }, { name: 'x', scope: 'read', projectId: 'p2' })).rejects.toThrow(/not found/i);
    await s.project('p1', 'e1', 'u');
    await expect(createApiToken(ctx, { userId: 'u' }, { name: 'x', scope: 'read', entityId: 'e1', projectId: 'p1' })).resolves.toBeTruthy();
    await s.share('project', 'p2', 'u', 'viewer');
    await expect(createApiToken(ctx, { userId: 'u' }, { name: 'x', scope: 'read', entityId: 'e1', projectId: 'p2' })).rejects.toThrow(/not found/i);
  });
});
