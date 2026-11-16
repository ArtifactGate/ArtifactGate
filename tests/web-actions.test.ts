import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionUser } from '@/auth/sessions';
import type { Ctx } from '@/domain/ctx';
import { Forbidden, NotFound } from '@/domain/errors';
import { countVersions } from '@/domain/artifacts';
import { resolveEntity } from '@/domain/entities';
import { getProject } from '@/domain/projects';
import { addIdpAction, createProjectAction, createTokenAction, shareAction } from '@/web/actions';
import { seed, testCtx } from './helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  await s.user('alice');
  await s.user('bob');
  await s.entity('acme', 'alice');
  await s.member('acme', 'alice', 'admin');
});
afterEach(async () => cleanup());

const as = (id: string): SessionUser => ({ userId: id, email: `${id}@x.com`, name: id, isInstanceAdmin: false, sessionId: 's' });
const form = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};

describe('web action cores', () => {
  it('createProjectAction creates and returns slug', async () => {
    const r = await createProjectAction(ctx, as('alice'), form({ entityId: 'acme', name: 'Design Review' }));
    expect(r.slug).toBe('design-review');
    const row = await ctx.db.selectFrom('projects').selectAll().where('id', '=', r.id).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ entity_id: 'acme', name: 'Design Review', created_by: 'alice' });
  });

  it('shareAction with unknown email returns invite url', async () => {
    await seed(ctx.db).project('p1', 'acme', 'alice');
    await seed(ctx.db).share('project', 'p1', 'alice', 'owner');
    const r = await shareAction(ctx, as('alice'), form({ type: 'project', id: 'p1', email: 'new@else.com', role: 'viewer' }));
    expect(r.inviteUrl).toMatch(/^http:\/\/localhost:3000\/invite\/agi_/);
    const inv = await ctx.db.selectFrom('invites').selectAll().executeTakeFirstOrThrow();
    expect(inv).toMatchObject({ email: 'new@else.com', scope: 'project', target_id: 'p1', role: 'viewer' });

    const known = await shareAction(ctx, as('alice'), form({ type: 'project', id: 'p1', email: 'BOB@x.com', role: 'editor' }));
    expect(known.inviteUrl).toBeUndefined();
    const m = await ctx.db.selectFrom('share_members').select('role').where('target_id', '=', 'p1').where('user_id', '=', 'bob').executeTakeFirstOrThrow();
    expect(m.role).toBe('editor');
  });

  it('createTokenAction returns token once and snippets containing APP_URL/mcp', async () => {
    const r = await createTokenAction(ctx, as('alice'), form({ name: 'laptop', scope: 'write', entityId: '' }));
    expect(r.token).toMatch(/^ag_/);
    expect(r.snippets.map((s) => s.label)).toEqual(['Claude Code', 'Codex', 'Cursor']);
    for (const s of r.snippets) {
      expect(s.code).toContain('http://localhost:3000/mcp');
      expect(s.code).toContain(`Bearer ${r.token}`);
    }
    const row = await ctx.db.selectFrom('api_tokens').selectAll().executeTakeFirstOrThrow();
    expect(row).toMatchObject({ user_id: 'alice', name: 'laptop', scope: 'write', entity_id: null });
    expect(JSON.stringify(row)).not.toContain(r.token);
  });

  it('addIdpAction by non-admin → Forbidden', async () => {
    const f = form({ kind: 'oidc', name: 'Corp', issuer: 'https://idp.example.com', clientId: 'cid', clientSecret: 's' });
    await expect(addIdpAction(ctx, as('bob'), f)).rejects.toBeInstanceOf(Forbidden);
    expect(await ctx.db.selectFrom('identity_providers').selectAll().execute()).toEqual([]);
  });
});

describe('page queries', () => {
  it('resolveEntity reports the actor role (member / instance admin / guest) and the sharing setting', async () => {
    const s = seed(ctx.db);
    await s.user('root', { admin: true });
    await s.project('p1', 'acme', 'alice');
    await s.share('project', 'p1', 'bob', 'viewer');
    expect(await resolveEntity(ctx, { userId: 'alice' }, 'acme')).toMatchObject({ id: 'acme', role: 'admin', allowExternalSharing: true });
    expect((await resolveEntity(ctx, { userId: 'root' }, 'acme')).role).toBe('admin');
    expect((await resolveEntity(ctx, { userId: 'bob' }, 'acme')).role).toBe('guest');
  });

  it('getProject: viewer gets it with role + entity slug; stranger gets NotFound', async () => {
    const s = seed(ctx.db);
    await s.user('eve');
    await s.project('p1', 'acme', 'alice');
    await s.share('project', 'p1', 'bob', 'viewer');
    expect(await getProject(ctx, { userId: 'bob' }, 'p1')).toMatchObject({ id: 'p1', entity_slug: 'acme', role: 'viewer' });
    await expect(getProject(ctx, { userId: 'eve' }, 'p1')).rejects.toBeInstanceOf(NotFound);
  });

  it('countVersions counts per artifact', async () => {
    const s = seed(ctx.db);
    await s.artifact('a1', 'acme', null, 'alice');
    await s.artifact('a2', 'acme', null, 'alice');
    const v = (id: string, artifact: string, n: number) => ({ id, artifact_id: artifact, number: n, created_by_user: 'alice', created_by_token: null, message: null, created_at: new Date().toISOString() });
    await ctx.db.insertInto('versions').values([v('v1', 'a1', 1), v('v2', 'a1', 2), v('v3', 'a2', 1)]).execute();
    expect(Object.fromEntries(await countVersions(ctx, ['a1', 'a2']))).toEqual({ a1: 2, a2: 1 });
    expect((await countVersions(ctx, [])).size).toBe(0);
  });
});
