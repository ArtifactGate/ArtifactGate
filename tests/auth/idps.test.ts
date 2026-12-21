import { afterEach, describe, expect, it } from 'vitest';
import { testCtx, seed } from '../helpers/seed';
import { Forbidden, InvalidInput } from '@/domain/errors';
import { bootstrapIdpFromEnv, createIdp, getIdpWithSecret, listIdentities, listIdps, updateIdp } from '@/auth/idps';

let cleanup: () => Promise<void>;
afterEach(async () => { await cleanup?.(); cleanup = undefined as never; });
const setup = async (over = {}) => {
  const t = await testCtx(over); cleanup = t.cleanup;
  await seed(t.ctx.db).user('admin', { admin: true });
  await seed(t.ctx.db).user('bob');
  return t.ctx;
};
const input = { kind: 'oidc' as const, name: 'Corp', issuer: 'https://idp.example.com/', clientId: 'cid', clientSecret: 'shh' };

describe('idps', () => {
  it('non-admin cannot create IdP (Forbidden)', async () => {
    const ctx = await setup();
    await expect(createIdp(ctx, { userId: 'bob' }, input)).rejects.toBeInstanceOf(Forbidden);
    await expect(createIdp(ctx, { userId: 'admin', tokenId: 't' }, input)).rejects.toBeInstanceOf(Forbidden);
  });
  it('http issuer refused unless localhost', async () => {
    const ctx = await setup();
    const a = { userId: 'admin' };
    await expect(createIdp(ctx, a, { ...input, issuer: 'http://idp.example.com' })).rejects.toBeInstanceOf(InvalidInput);
    await expect(createIdp(ctx, a, { ...input, issuer: 'http://localhost:8080' })).resolves.toHaveProperty('id');
  });
  it('encrypts secret, audits, updates', async () => {
    const ctx = await setup();
    const { id } = await createIdp(ctx, { userId: 'admin' }, input);
    const row = await ctx.db.selectFrom('identity_providers').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
    expect(row.issuer).toBe('https://idp.example.com/');
    expect(row.client_secret_enc).not.toContain('shh');
    expect((await getIdpWithSecret(ctx, id))?.clientSecret).toBe('shh');
    await updateIdp(ctx, { userId: 'admin' }, id, { enabled: false, clientSecret: 'new' });
    expect((await getIdpWithSecret(ctx, id))?.clientSecret).toBe('new');
    expect(await listIdps(ctx, { enabledOnly: true })).toHaveLength(0);
    const acts = (await ctx.db.selectFrom('audit_events').select('action').execute()).map((r) => r.action);
    expect(acts).toEqual(expect.arrayContaining(['idp.created', 'idp.updated']));
  });
  it('listIdps never exposes secret', async () => {
    const ctx = await setup();
    await createIdp(ctx, { userId: 'admin' }, input);
    const list = await listIdps(ctx, { enabledOnly: false });
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toMatch(/secret|shh/i);
  });
  it('bootstrap creates once, idempotent', async () => {
    const ctx = await setup({ oidc: { issuer: 'https://accounts.google.com', clientId: 'g', clientSecret: 's' } });
    await bootstrapIdpFromEnv(ctx);
    await bootstrapIdpFromEnv(ctx);
    const list = await listIdps(ctx, { enabledOnly: false });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ kind: 'google', name: 'accounts.google.com' });
  });
  it('bootstrap is a no-op without config; public client stores empty secret', async () => {
    const ctx = await setup();
    await bootstrapIdpFromEnv(ctx);
    expect(await listIdps(ctx, { enabledOnly: false })).toHaveLength(0);
    const { id } = await createIdp(ctx, { userId: 'admin' }, { ...input, clientSecret: '' });
    expect((await getIdpWithSecret(ctx, id))?.clientSecret).toBe('');
  });
  it('issuer trailing slash preserved', async () => {
    const ctx = await setup();
    const { id } = await createIdp(ctx, { userId: 'admin' }, { ...input, issuer: ' https://auth.example.com/application/o/ag/ ' });
    const r = await ctx.db.selectFrom('identity_providers').select('issuer').where('id', '=', id).executeTakeFirstOrThrow();
    expect(r.issuer).toBe('https://auth.example.com/application/o/ag/');
  });
  it('refuses a second provider for the same issuer, with or without the trailing slash', async () => {
    const ctx = await setup();
    await createIdp(ctx, { userId: 'admin' }, input);
    for (const issuer of ['https://idp.example.com/', 'https://idp.example.com', ' https://idp.example.com// ']) {
      await expect(createIdp(ctx, { userId: 'admin' }, { ...input, issuer })).rejects.toBeInstanceOf(InvalidInput);
    }
    expect(await listIdps(ctx, { enabledOnly: false })).toHaveLength(1);
  });
  it('updateIdp refuses a blank name or client id; an empty secret clears it (public client)', async () => {
    const ctx = await setup();
    const { id } = await createIdp(ctx, { userId: 'admin' }, input);
    await expect(updateIdp(ctx, { userId: 'admin' }, id, { name: '  ' })).rejects.toBeInstanceOf(InvalidInput);
    await expect(updateIdp(ctx, { userId: 'admin' }, id, { clientId: '' })).rejects.toBeInstanceOf(InvalidInput);
    await updateIdp(ctx, { userId: 'admin' }, id, { clientSecret: '' });
    expect((await getIdpWithSecret(ctx, id))?.clientSecret).toBe('');
    expect((await getIdpWithSecret(ctx, id))?.name).toBe('Corp');
  });
  it('bootstrap treats issuer with/without trailing slash as the same IdP', async () => {
    const ctx = await setup({ oidc: { issuer: 'https://x.example.com', clientId: 'c' } });
    await createIdp(ctx, { userId: 'admin' }, { ...input, issuer: 'https://x.example.com/' });
    await bootstrapIdpFromEnv(ctx);
    expect(await listIdps(ctx, { enabledOnly: false })).toHaveLength(1);
  });

  it('listIdentities returns only that user\'s identities with provider names', async () => {
    const ctx = await setup();
    const { id } = await createIdp(ctx, { userId: 'admin' }, input);
    const row = (user_id: string, subject: string) => ({ id: subject, user_id, provider_id: id, issuer: input.issuer, subject, email: `${user_id}@x.com`, created_at: new Date().toISOString() });
    await ctx.db.insertInto('identities').values([row('bob', 's1'), row('admin', 's2')]).execute();
    expect(await listIdentities(ctx, 'bob')).toEqual([
      { id: 's1', providerId: id, providerName: 'Corp', issuer: input.issuer, email: 'bob@x.com', createdAt: expect.any(String) },
    ]);
  });
});
