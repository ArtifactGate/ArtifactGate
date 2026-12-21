import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { authenticateBearer } from '@/auth/tokens';
import { run } from '../../scripts/admin.mts';
import { testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
let out: string[];
beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  out = [];
});
afterEach(async () => cleanup());
const io = { log: (s: string) => out.push(s) };

describe('admin cli', () => {
  it('create-admin twice yields one user', async () => {
    expect(await run(['create-admin', '--email', 'Boss@Acme.com', '--name', 'Boss'], ctx, io)).toBe(0);
    expect(await run(['create-admin', '--email', 'boss@acme.com'], ctx, io)).toBe(0);
    const users = await ctx.db.selectFrom('users').selectAll().execute();
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({ email: 'boss@acme.com', is_instance_admin: 1 });
  });

  it('seed-docs publishes the repo guides once, then reports unchanged', async () => {
    expect(await run(['seed-docs'], ctx, io)).toBe(0);
    expect(await run(['seed-docs'], ctx, io)).toBe(0);
    expect(out).toEqual(['built-in docs created', 'built-in docs unchanged (or not found)']);
    const titles = await ctx.db.selectFrom('artifacts').select('title').orderBy('title').execute();
    expect(titles.map((t) => t.title)).toEqual(['Admin guide', 'User guide']);
  });

  it('create-entity makes admin-email an entity admin', async () => {
    await run(['create-admin', '--email', 'boss@acme.com'], ctx, io);
    expect(await run(['create-entity', '--slug', 'acme', '--name', 'Acme', '--admin-email', 'lead@acme.com'], ctx, io)).toBe(0);
    const m = await ctx.db.selectFrom('entity_members as em').innerJoin('users as u', 'u.id', 'em.user_id').select(['u.email', 'em.role']).execute();
    expect(m).toEqual([{ email: 'lead@acme.com', role: 'admin' }]);
  });

  it('create-entity with a taken slug creates neither the entity nor the admin user', async () => {
    await run(['create-entity', '--slug', 'acme', '--name', 'Acme', '--admin-email', 'lead@acme.com'], ctx, io);
    expect(await run(['create-entity', '--slug', 'acme', '--name', 'Again', '--admin-email', 'new@acme.com'], ctx, io)).not.toBe(0);
    expect(await ctx.db.selectFrom('users').select('id').where('email', '=', 'new@acme.com').executeTakeFirst()).toBeUndefined();
    expect(await ctx.db.selectFrom('entities').select('name').execute()).toEqual([{ name: 'Acme' }]);
  });

  it('create-token prints ag_ token that authenticates', async () => {
    await run(['create-admin', '--email', 'boss@acme.com'], ctx, io);
    expect(await run(['create-token', '--email', 'boss@acme.com', '--name', 'laptop'], ctx, io)).toBe(0);
    const token = out.join('\n').match(/ag_[A-Za-z0-9_-]{43}/)![0];
    expect(await authenticateBearer(ctx, `Bearer ${token}`)).toMatchObject({ tokenScope: 'write' });
  });

  it('create-token for unknown email fails', async () => {
    expect(await run(['create-token', '--email', 'nobody@x.com', '--name', 'x'], ctx, io)).toBe(1);
  });

  it('unknown command exits non-zero with usage', async () => {
    expect(await run(['nope'], ctx, io)).toBe(1);
    expect(out.join('\n')).toMatch(/usage/i);
  });
});

describe('admin cli gc', () => {
  it('gc reports what it purged', async () => {
    const ctxOut: string[] = [];
    const { ctx: c, cleanup: done } = await testCtx();
    expect(await run(['gc'], c, { log: (s) => ctxOut.push(s) })).toBe(0);
    expect(ctxOut.join('\n')).toMatch(/gc: purged 0 artifact\(s\), deleted 0 file\(s\)/);
    await done();
  });
});

describe('group-sync command', () => {
  it('reports not configured, then runs every grant', async () => {
    expect(await run(['group-sync'], ctx, io)).toBe(1);
    expect(out.at(-1)).toMatch(/not configured/);
    const { fakeDirectory } = await import('../helpers/fake-directory');
    const c = { ...ctx, config: { ...ctx.config, google: { clientEmail: 'a', privateKey: 'k', adminSubject: 's' } }, directory: fakeDirectory({}) };
    expect(await run(['group-sync'], c, io)).toBe(0);
    expect(out.at(-1)).toBe('group sync: 0 grant(s), 0 failed');
  });
});
