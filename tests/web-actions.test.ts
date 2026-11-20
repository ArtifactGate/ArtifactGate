import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionUser } from '@/auth/sessions';
import type { Ctx } from '@/domain/ctx';
import { Conflict, Forbidden, InvalidInput, NotFound } from '@/domain/errors';
import { countVersions } from '@/domain/artifacts';
import { resolveEntity } from '@/domain/entities';
import { getProject } from '@/domain/projects';
import { setShareRoleAction, updateIdpAction, renameProjectAction, setProjectArchivedAction, addCommentAction, addIdpAction, cancelDispatchAction, deleteTagAction, enqueueDispatchAction, mergeTagsAction, renameTagAction, setTagsAction, createEntityAction, replyCommentAction, resolveCommentAction, createProjectAction, createTokenAction, deleteArtifactAction, inviteMemberAction, moveArtifactAction, restoreArtifactAction, restoreVersionAction, shareAction } from '@/web/actions';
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
  it('renameProjectAction renames; setProjectArchivedAction archives and unarchives', async () => {
    const { id } = await createProjectAction(ctx, as('alice'), form({ entityId: 'acme', name: 'Old name' }));
    await renameProjectAction(ctx, as('alice'), form({ projectId: id, name: 'New name' }));
    expect(await ctx.db.selectFrom('projects').select(['name', 'slug']).where('id', '=', id).executeTakeFirstOrThrow()).toEqual({ name: 'New name', slug: 'old-name' });
    await setProjectArchivedAction(ctx, as('alice'), form({ projectId: id, archived: '1' }));
    expect((await ctx.db.selectFrom('projects').select('archived_at').where('id', '=', id).executeTakeFirstOrThrow()).archived_at).not.toBeNull();
    await setProjectArchivedAction(ctx, as('alice'), form({ projectId: id, archived: '0' }));
    expect((await ctx.db.selectFrom('projects').select('archived_at').where('id', '=', id).executeTakeFirstOrThrow()).archived_at).toBeNull();
    await expect(renameProjectAction(ctx, as('bob'), form({ projectId: id, name: 'x' }))).rejects.toBeInstanceOf(NotFound);
  });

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

  it('setShareRoleAction changes an existing member by id, even one whose account is unverified (no invite)', async () => {
    await seed(ctx.db).project('p1', 'acme', 'alice');
    await seed(ctx.db).share('project', 'p1', 'alice', 'owner');
    await seed(ctx.db).share('project', 'p1', 'bob', 'viewer');
    await ctx.db.insertInto('password_credentials').values({ user_id: 'bob', hash: 'x', pepper_version: 1, updated_at: new Date().toISOString() } as never).execute();
    await setShareRoleAction(ctx, as('alice'), form({ type: 'project', id: 'p1', userId: 'bob', role: 'editor' }));
    expect((await ctx.db.selectFrom('share_members').select('role').where('user_id', '=', 'bob').executeTakeFirstOrThrow()).role).toBe('editor');
    expect(await ctx.db.selectFrom('invites').select('id').execute()).toEqual([]);
    await expect(setShareRoleAction(ctx, as('bob'), form({ type: 'project', id: 'p1', userId: 'alice', role: 'viewer' }))).rejects.toBeInstanceOf(Forbidden);
    await seed(ctx.db).user('carol');
    await expect(setShareRoleAction(ctx, as('alice'), form({ type: 'project', id: 'p1', userId: 'carol', role: 'viewer' }))).rejects.toBeInstanceOf(NotFound);
    expect(await ctx.db.selectFrom('share_members').select('user_id').where('user_id', '=', 'carol').execute()).toEqual([]); // never adds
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

  it('createEntityAction with an invalid admin email creates nothing; retry with a valid one succeeds', async () => {
    await seed(ctx.db).user('root', { admin: true });
    const f = (adminEmail: string) => form({ slug: 'newco', name: 'NewCo', adminEmail });
    await expect(createEntityAction(ctx, as('root'), f('not-an-email'))).rejects.toBeInstanceOf(InvalidInput);
    expect(await ctx.db.selectFrom('entities').select('id').where('slug', '=', 'newco').execute()).toEqual([]);
    expect(await createEntityAction(ctx, as('root'), f('bob@x.com'))).toEqual({});
  });

  it('updateIdpAction: removing the secret while typing a new one is refused; removing alone clears it', async () => {
    await ctx.db.updateTable('users').set({ is_instance_admin: 1 }).where('id', '=', 'alice').execute();
    const { id } = await addIdpAction(ctx, as('alice'), form({ kind: 'oidc', name: 'Corp', issuer: 'https://idp.example.com', clientId: 'c', clientSecret: 's' }));
    await expect(updateIdpAction(ctx, as('alice'), form({ id, noSecret: 'on', clientSecret: 'new' }))).rejects.toBeInstanceOf(InvalidInput);
    await updateIdpAction(ctx, as('alice'), form({ id, noSecret: 'on' }));
    const { getIdpWithSecret } = await import('@/auth/idps');
    expect((await getIdpWithSecret(ctx, id))?.clientSecret).toBe('');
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

describe('no account enumeration through add-by-email', () => {
  // bob@x.com has an account; ghost@x.com does not. Callers without rights must not be able to tell them apart.
  const outcome = (p: Promise<unknown>) => p.then(() => 'ok', (e: Error) => `${e.constructor.name}: ${e.message}`);

  it('inviteMemberAction: non-member and plain member get the same refusal for known and unknown emails', async () => {
    const s = seed(ctx.db);
    await s.user('eve');
    await s.user('mia');
    await s.member('acme', 'mia', 'member');
    for (const who of ['eve', 'mia']) {
      const known = await outcome(inviteMemberAction(ctx, as(who), form({ entityId: 'acme', email: 'bob@x.com', role: 'member' })));
      const unknown = await outcome(inviteMemberAction(ctx, as(who), form({ entityId: 'acme', email: 'ghost@x.com', role: 'member' })));
      expect(known).toBe(unknown);
      expect(known).toMatch(who === 'eve' ? /^NotFound/ : /^Forbidden/);
    }
    expect(await ctx.db.selectFrom('invites').selectAll().execute()).toEqual([]);
  });

  it('shareAction: non-member and viewer get the same refusal for known and unknown emails', async () => {
    const s = seed(ctx.db);
    await s.user('eve');
    await s.user('vic');
    await s.project('p1', 'acme', 'alice');
    await s.share('project', 'p1', 'vic', 'viewer');
    for (const who of ['eve', 'vic']) {
      const known = await outcome(shareAction(ctx, as(who), form({ type: 'project', id: 'p1', email: 'bob@x.com', role: 'viewer' })));
      const unknown = await outcome(shareAction(ctx, as(who), form({ type: 'project', id: 'p1', email: 'ghost@x.com', role: 'viewer' })));
      expect(known).toBe(unknown);
      expect(known).toMatch(who === 'eve' ? /^NotFound/ : /^Forbidden/);
    }
    expect(await ctx.db.selectFrom('invites').selectAll().execute()).toEqual([]);
  });
});

describe('artifact lifecycle actions', () => {
  const html = [{ path: 'index.html', content: '<p>x</p>', encoding: 'utf8' as const }];
  const setup = async () => {
    const s = seed(ctx.db);
    await s.member('acme', 'bob');
    await s.project('p1', 'acme', 'alice');
    await s.share('project', 'p1', 'alice', 'owner');
    await s.share('project', 'p1', 'bob', 'editor');
    const { publishArtifact } = await import('@/domain/artifacts');
    return (await publishArtifact(ctx, { userId: 'bob' }, { entityId: 'acme', projectId: 'p1', title: 'Doc', kind: 'html', files: html })).artifact.id;
  };

  it('deleteArtifactAction: editor Forbidden, owner deletes; restoreArtifactAction brings it back', async () => {
    const id = await setup();
    await expect(deleteArtifactAction(ctx, as('bob'), form({ artifactId: id }))).rejects.toBeInstanceOf(Forbidden);
    await deleteArtifactAction(ctx, as('alice'), form({ artifactId: id }));
    expect((await ctx.db.selectFrom('artifacts').select('deleted_at').where('id', '=', id).executeTakeFirstOrThrow()).deleted_at).not.toBeNull();
    await restoreArtifactAction(ctx, as('alice'), form({ artifactId: id }));
    expect((await ctx.db.selectFrom('artifacts').select('deleted_at').where('id', '=', id).executeTakeFirstOrThrow()).deleted_at).toBeNull();
  });

  it('restoreVersionAction: editor makes v1 current again; viewer Forbidden', async () => {
    const id = await setup();
    const { updateArtifact, getArtifact } = await import('@/domain/artifacts');
    await updateArtifact(ctx, { userId: 'bob' }, { artifactId: id, files: [{ path: 'index.html', content: '<p>two</p>', encoding: 'utf8' }] });
    await seed(ctx.db).user('carol');
    await seed(ctx.db).share('project', 'p1', 'carol', 'viewer');
    await expect(restoreVersionAction(ctx, as('carol'), form({ artifactId: id, version: '1' }))).rejects.toBeInstanceOf(Forbidden);
    await expect(restoreVersionAction(ctx, as('bob'), form({ artifactId: id, version: 'x' }))).rejects.toBeInstanceOf(InvalidInput);
    const v = await restoreVersionAction(ctx, as('bob'), form({ artifactId: id, version: '1' }));
    expect(v.number).toBe(3);
    const cur = await getArtifact(ctx, { userId: 'bob' }, { artifactId: id });
    expect(cur.version.message).toBe('Restored from v1');
  });

  it('restoreVersionAction: stale expectedVersion (someone published meanwhile) is a Conflict', async () => {
    const id = await setup();
    const { updateArtifact } = await import('@/domain/artifacts');
    await updateArtifact(ctx, { userId: 'bob' }, { artifactId: id, files: [{ path: 'index.html', content: '<p>two</p>', encoding: 'utf8' }] });
    // page rendered at v2 as latest; an agent publishes v3 before the click
    await updateArtifact(ctx, { userId: 'bob' }, { artifactId: id, files: [{ path: 'index.html', content: '<p>three</p>', encoding: 'utf8' }] });
    await expect(restoreVersionAction(ctx, as('bob'), form({ artifactId: id, version: '1', expectedVersion: '2' }))).rejects.toBeInstanceOf(Conflict);
    expect((await restoreVersionAction(ctx, as('bob'), form({ artifactId: id, version: '1', expectedVersion: '3' }))).number).toBe(4);
  });

  it('moveArtifactAction: empty toProjectId means loose', async () => {
    const id = await setup();
    await moveArtifactAction(ctx, as('alice'), form({ artifactId: id, toProjectId: '' }));
    expect((await ctx.db.selectFrom('artifacts').select('project_id').where('id', '=', id).executeTakeFirstOrThrow()).project_id).toBeNull();
  });
});

describe("'none' select sentinel (Radix Select can't carry an empty value)", () => {
  it("moveArtifactAction: toProjectId 'none' means loose", async () => {
    const s = seed(ctx.db);
    await s.project('p9', 'acme', 'alice');
    await s.share('project', 'p9', 'alice', 'owner');
    const { publishArtifact } = await import('@/domain/artifacts');
    const { artifact } = await publishArtifact(ctx, { userId: 'alice' }, { entityId: 'acme', projectId: 'p9', title: 'Doc', kind: 'html', files: [{ path: 'index.html', content: 'x', encoding: 'utf8' }] });
    await moveArtifactAction(ctx, as('alice'), form({ artifactId: artifact.id, toProjectId: 'none' }));
    expect((await ctx.db.selectFrom('artifacts').select('project_id').where('id', '=', artifact.id).executeTakeFirstOrThrow()).project_id).toBeNull();
  });

  it("createTokenAction: entityId 'none' means not narrowed", async () => {
    await createTokenAction(ctx, as('alice'), form({ name: 'cli', scope: 'write', entityId: 'none' }));
    const row = await ctx.db.selectFrom('api_tokens').select('entity_id').where('name', '=', 'cli').executeTakeFirstOrThrow();
    expect(row.entity_id).toBeNull();
  });
});

describe('comment actions', () => {
  const setup = async () => {
    const s = seed(ctx.db);
    await s.user('carol');
    await s.member('acme', 'bob');
    await s.member('acme', 'carol');
    await s.project('pc', 'acme', 'alice');
    await s.share('project', 'pc', 'alice', 'owner');
    await s.share('project', 'pc', 'bob', 'commenter');
    await s.share('project', 'pc', 'carol', 'viewer');
    const { publishArtifact } = await import('@/domain/artifacts');
    return (await publishArtifact(ctx, { userId: 'alice' }, { entityId: 'acme', projectId: 'pc', title: 'Doc', kind: 'html', files: [{ path: 'index.html', content: '<p>hello world</p>', encoding: 'utf8' }] })).artifact.id;
  };
  const threads = async (id: string) => (await import('@/domain/comments')).listThreads(ctx, { userId: 'alice' }, { artifactId: id });

  it('addCommentAction stores body and anchor JSON from the form', async () => {
    const id = await setup();
    await addCommentAction(ctx, as('bob'), form({ artifactId: id, version: '1', body: 'Typo?', anchor: JSON.stringify({ file: 'index.html', quote: 'hello' }) }));
    const [t] = await threads(id);
    expect(t.root).toMatchObject({ bodyText: 'Typo?', anchor: { file: 'index.html', quote: 'hello' } });
  });

  it('addCommentAction: malformed anchor JSON → InvalidInput; empty anchor → none', async () => {
    const id = await setup();
    await expect(addCommentAction(ctx, as('bob'), form({ artifactId: id, body: 'x', anchor: '{nope' }))).rejects.toBeInstanceOf(InvalidInput);
    await addCommentAction(ctx, as('bob'), form({ artifactId: id, body: 'plain', anchor: '' }));
    expect((await threads(id))[0].root.anchor).toBeNull();
  });

  it('reply, resolve toggle, viewer Forbidden', async () => {
    const id = await setup();
    await addCommentAction(ctx, as('bob'), form({ artifactId: id, body: 'root' }));
    const rootId = (await threads(id))[0].root.id;
    await replyCommentAction(ctx, as('alice'), form({ commentId: rootId, body: 'ack' }));
    await resolveCommentAction(ctx, as('bob'), form({ commentId: rootId, resolved: '1' }));
    let [t] = await threads(id);
    expect(t.replies).toHaveLength(1);
    expect(t.root.resolvedAt).not.toBeNull();
    await resolveCommentAction(ctx, as('bob'), form({ commentId: rootId, resolved: '0' }));
    [t] = await threads(id);
    expect(t.root.resolvedAt).toBeNull();
    await expect(addCommentAction(ctx, as('carol'), form({ artifactId: id, body: 'x' }))).rejects.toBeInstanceOf(Forbidden);
  });

  it('enqueueDispatchAction & cancelDispatchAction manage agent feedback queue', async () => {
    const id = await setup();
    const { listDispatches } = await import('@/domain/dispatch');
    await addCommentAction(ctx, as('bob'), form({ artifactId: id, body: 'Fix section 2' }));
    const rootId = (await threads(id))[0].root.id;
    await enqueueDispatchAction(ctx, as('bob'), form({ artifactId: id, version: '1', commentId: rootId, note: 'Clarify stats' }));
    await expect(enqueueDispatchAction(ctx, as('carol'), form({ artifactId: id, commentId: rootId }))).rejects.toBeInstanceOf(Forbidden);
    const items = await listDispatches(ctx, { userId: 'alice' }, { artifactId: id });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ commentId: rootId, note: 'Clarify stats', status: 'queued' });
    await cancelDispatchAction(ctx, as('bob'), form({ dispatchId: items[0].id }));
    expect(await listDispatches(ctx, { userId: 'alice' }, { artifactId: id })).toEqual([]);
  });
});

describe('tag actions', () => {
  const setup = async () => {
    const s = seed(ctx.db);
    await s.member('acme', 'bob');
    await s.project('pt', 'acme', 'alice');
    await s.share('project', 'pt', 'alice', 'owner');
    await s.share('project', 'pt', 'bob', 'editor');
  };
  const tagForm = (o: Record<string, string>, tags: string[]) => {
    const f = form(o);
    for (const t of tags) f.append('tag', t);
    return f;
  };

  it('setTagsAction reads repeated tag fields', async () => {
    await setup();
    await setTagsAction(ctx, as('bob'), tagForm({ type: 'project', id: 'pt' }, ['Design', 'q4', 'design']));
    const { tagsFor } = await import('@/domain/tags');
    expect((await tagsFor(ctx, [{ type: 'project', id: 'pt' }])).get('project:pt')).toEqual(['Design', 'q4']);
  });

  it('rename / merge / delete actions are admin-only', async () => {
    await setup();
    await setTagsAction(ctx, as('alice'), tagForm({ type: 'project', id: 'pt' }, ['a', 'b']));
    const id = async (n: string) => (await ctx.db.selectFrom('tags').select('id').where('name', '=', n).executeTakeFirstOrThrow()).id;
    await expect(renameTagAction(ctx, as('bob'), form({ tagId: await id('a'), name: 'A' }))).rejects.toBeInstanceOf(Forbidden);
    await renameTagAction(ctx, as('alice'), form({ tagId: await id('a'), name: 'Alpha' }));
    await mergeTagsAction(ctx, as('alice'), form({ fromId: await id('b'), intoId: await id('Alpha') }));
    await deleteTagAction(ctx, as('alice'), form({ tagId: await id('Alpha') }));
    expect(await ctx.db.selectFrom('tags').selectAll().execute()).toEqual([]);
  });
});

describe('group + domain action cores', async () => {
  const { fakeDirectory } = await import('./helpers/fake-directory');
  const { createGroupGrantAction, setGroupGrantRoleAction, deleteGroupGrantAction, linkDomainAction, unlinkDomainAction } = await import('@/web/actions');
  const { listEntityMembers } = await import('@/domain/entities');
  it('grant → raise role → delete; linking a domain needs an instance admin; members carry their source', async () => {
    const g: Ctx = { ...ctx, config: { ...ctx.config, google: { clientEmail: 'a', privateKey: 'k', adminSubject: 's' } }, directory: fakeDirectory({ 'eng@x.com': [] }) };
    const id = await createGroupGrantAction(g, as('alice'), form({ scope: 'entity', targetId: 'acme', groupEmail: 'eng@x.com' }));
    await setGroupGrantRoleAction(g, as('alice'), form({ grantId: id, role: 'admin' }));
    expect((await g.db.selectFrom('group_grants').select('role').executeTakeFirstOrThrow()).role).toBe('admin');
    await deleteGroupGrantAction(g, as('alice'), form({ grantId: id }));
    await expect(linkDomainAction(g, as('alice'), form({ entityId: 'acme', domain: 'x.com' }))).rejects.toBeInstanceOf(Forbidden);
    await seed(g.db).user('root', { admin: true });
    await linkDomainAction(g, { ...as('root'), isInstanceAdmin: true }, form({ entityId: 'acme', domain: 'x.com' }));
    await unlinkDomainAction(g, { ...as('root'), isInstanceAdmin: true }, form({ entityId: 'acme', domain: 'x.com' }));
    expect((await listEntityMembers(g, { userId: 'alice' }, 'acme'))[0]).toMatchObject({ source: 'direct' });
  });
});
