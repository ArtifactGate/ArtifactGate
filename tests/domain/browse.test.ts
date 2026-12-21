import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { publishArtifact, updateArtifact } from '@/domain/artifacts';
import { browseEntity } from '@/domain/browse';
import { setTags } from '@/domain/tags';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
const A = (u: string) => ({ userId: u });
const html = [{ path: 'index.html', content: 'x', encoding: 'utf8' as const }];
const ids: Record<string, string> = {};

beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  for (const u of ['ea', 'm', 'nobody']) await s.user(u);
  await s.entity('e1', 'ea');
  await s.member('e1', 'ea', 'admin');
  await s.member('e1', 'm');
  await s.member('e1', 'nobody');
  await s.project('design', 'e1', 'ea');
  await s.project('infra', 'e1', 'ea');
  await s.share('project', 'design', 'm', 'editor');
  const pub = async (title: string, projectId?: string) =>
    (ids[title] = (await publishArtifact(ctx, A('ea'), { entityId: 'e1', projectId, title, kind: 'html', files: html })).artifact.id);
  await pub('Loose 100% plan');
  await pub('Loose_other');
  await pub('Mockup', 'design');
  await pub('Runbook', 'infra');
  await setTags(ctx, A('ea'), { target: { type: 'project', id: 'design' }, names: ['ux', 'q4'] });
  await setTags(ctx, A('ea'), { target: { type: 'project', id: 'infra' }, names: ['ops'] });
  await setTags(ctx, A('ea'), { target: { type: 'artifact', id: ids['Loose 100% plan'] }, names: ['q4'] });
  await setTags(ctx, A('ea'), { target: { type: 'artifact', id: ids['Mockup'] }, names: ['ux'] });
});
afterEach(async () => cleanup());

const titles = async (actor: string, f: Parameters<typeof browseEntity>[2] extends infer T ? Omit<T & object, 'entityId'> : never) =>
  (await browseEntity(ctx, A(actor), { entityId: 'e1', ...f })).map((i) => `${i.type}:${i.title}`).sort();

describe('browseEntity', () => {
  it('lists projects and loose artifacts (not in-project artifacts) with tags', async () => {
    const items = await browseEntity(ctx, A('ea'), { entityId: 'e1' });
    expect(items.map((i) => `${i.type}:${i.title}`).sort()).toEqual(['artifact:Loose 100% plan', 'artifact:Loose_other', 'project:design', 'project:infra']);
    expect(items.find((i) => i.title === 'design')!.tags).toEqual(['q4', 'ux']);
  });

  it('match all (default) vs any; tag names are case-insensitive', async () => {
    expect(await titles('ea', { tags: ['Q4', 'ux'] })).toEqual(['project:design']);
    expect(await titles('ea', { tags: ['q4', 'ops'], match: 'any' })).toEqual(['artifact:Loose 100% plan', 'project:design', 'project:infra']);
    expect(await titles('ea', { tags: ['nope'] })).toEqual([]);
  });

  it('a tag filter shows in-project artifacts that carry the tag themselves (chip counts match the list)', async () => {
    expect(await titles('ea', { tags: ['ux'] })).toEqual(['artifact:Mockup', 'project:design']);
  });

  it('search also finds artifacts inside projects', async () => {
    expect(await titles('ea', { q: 'runbook' })).toEqual(['artifact:Runbook']);
  });

  it('filter tag names are normalized like stored names (inner whitespace)', async () => {
    await setTags(ctx, A('ea'), { target: { type: 'artifact', id: ids['Loose_other'] }, names: ['two words'] });
    expect(await titles('ea', { tags: ['  Two   Words '] })).toEqual(['artifact:Loose_other']);
  });

  it('deep includes artifacts inside matching projects', async () => {
    expect(await titles('ea', { tags: ['ops'] })).toEqual(['project:infra']);
    expect(await titles('ea', { tags: ['ops'], deep: true })).toEqual(['artifact:Runbook', 'project:infra']);
    // an in-project artifact with its own matching tag shows with deep too
    expect(await titles('ea', { tags: ['ux'], deep: true })).toEqual(['artifact:Mockup', 'project:design']);
  });

  it('search is a literal, case-insensitive substring', async () => {
    expect(await titles('ea', { q: '100%' })).toEqual(['artifact:Loose 100% plan']);
    expect(await titles('ea', { q: '_' })).toEqual(['artifact:Loose_other']);
    expect(await titles('ea', { q: 'DESIGN' })).toEqual(['project:design']);
    expect(await titles('ea', { q: '\\' })).toEqual([]);
  });

  it('sorts by name or most recently updated', async () => {
    const byName = (await browseEntity(ctx, A('ea'), { entityId: 'e1', sort: 'name' })).map((i) => i.title);
    expect(byName).toEqual(['design', 'infra', 'Loose 100% plan', 'Loose_other']);
    await updateArtifact(ctx, A('ea'), { artifactId: ids['Runbook'], files: [{ path: 'index.html', content: 'y', encoding: 'utf8' }] });
    expect((await browseEntity(ctx, A('ea'), { entityId: 'e1', sort: 'updated' }))[0].title).toBe('infra'); // project bumped by its artifact
  });

  it('never shows items the actor cannot see', async () => {
    expect(await titles('m', {})).toEqual(['project:design']);
    expect(await titles('m', { tags: ['ops'], match: 'any', deep: true })).toEqual([]);
    expect(await titles('nobody', { tags: ['q4'] })).toEqual([]);
    expect(await titles('ea', { })).toHaveLength(4);
  });

  it('searches artifact content and ranks title matches ahead of content matches', async () => {
    await publishArtifact(ctx, A('ea'), {
      entityId: 'e1', title: 'Zeppelin Notes', kind: 'markdown',
      files: [{ path: 'index.md', content: 'General aviation overview', encoding: 'utf8' }],
    });
    await publishArtifact(ctx, A('ea'), {
      entityId: 'e1', projectId: 'infra', title: 'Launch Checklist', kind: 'markdown',
      files: [{ path: 'index.md', content: 'Step 1: inflate the zeppelin ballast tanks safely.', encoding: 'utf8' }],
    });

    const hits = await browseEntity(ctx, A('ea'), { entityId: 'e1', q: 'zeppelin' });
    expect(hits.map((h) => [h.title, h.match])).toEqual([
      ['Zeppelin Notes', 'title'],
      ['Launch Checklist', 'content'],
    ]);
    expect(hits[1].snippet).toContain('zeppelin ballast');
  });
});

describe('browse by comments + archived', () => {
  const at = (id: string, iso: string) => ctx.db.updateTable('comments').set({ created_at: iso }).where('id', '=', id).execute();
  const setup = async () => {
    const { addComment, replyComment, setResolved, deleteComment } = await import('@/domain/comments');
    const run = await addComment(ctx, A('ea'), { artifactId: ids['Runbook'], body: 'old, resolved' });
    await at(run.id, '2026-01-01T00:00:00.000Z');
    await setResolved(ctx, A('ea'), { commentId: run.id, resolved: true });
    const mock = await addComment(ctx, A('ea'), { artifactId: ids['Mockup'], body: 'open' });
    await at(mock.id, '2026-02-01T00:00:00.000Z');
    const reply = await replyComment(ctx, A('ea'), { commentId: mock.id, body: 'reply' });
    await at(reply.id, '2026-03-01T00:00:00.000Z');
    const gone = await addComment(ctx, A('ea'), { artifactId: ids['Loose 100% plan'], body: 'deleted' });
    await deleteComment(ctx, A('ea'), gone.id);
  };
  const byTitle = async (f: Omit<Parameters<typeof browseEntity>[2], 'entityId'>) =>
    Object.fromEntries((await browseEntity(ctx, A('ea'), { entityId: 'e1', ...f })).map((i) => [`${i.type}:${i.title}`, i]));

  it('counts open root threads and the latest comment, projects over their artifacts; deleted comments ignored', async () => {
    await setup();
    const items = await byTitle({});
    expect(items['project:design']).toMatchObject({ openComments: 1, lastCommentAt: '2026-03-01T00:00:00.000Z' });
    expect(items['project:infra']).toMatchObject({ openComments: 0, lastCommentAt: '2026-01-01T00:00:00.000Z' });
    expect(items['artifact:Loose 100% plan']).toMatchObject({ openComments: 0, lastCommentAt: null });
  });

  it('a thread whose first comment was deleted but has replies still counts as open (as on the artifact page)', async () => {
    const { addComment, replyComment, deleteComment } = await import('@/domain/comments');
    const root = await addComment(ctx, A('ea'), { artifactId: ids['Loose_other'], body: 'root' });
    await replyComment(ctx, A('ea'), { commentId: root.id, body: 'reply' });
    await deleteComment(ctx, A('ea'), root.id);
    expect((await byTitle({}))['artifact:Loose_other']).toMatchObject({ openComments: 1 });
  });

  it('artifacts inside an archived project keep their project name in search results', async () => {
    const { setProjectArchived } = await import('@/domain/projects');
    await setProjectArchived(ctx, A('ea'), { projectId: 'infra', archived: true });
    expect((await byTitle({ q: 'Runbook' }))['artifact:Runbook']).toMatchObject({ projectName: 'infra' });
  });

  it('openOnly keeps items with open threads; sort by comments puts the newest first and uncommented last', async () => {
    await setup();
    expect(await titles('ea', { openOnly: true })).toEqual(['project:design']);
    const order = (await browseEntity(ctx, A('ea'), { entityId: 'e1', sort: 'comments' })).map((i) => `${i.type}:${i.title}`);
    expect(order.slice(0, 2)).toEqual(['project:design', 'project:infra']);
    expect(order.slice(2).sort()).toEqual(['artifact:Loose 100% plan', 'artifact:Loose_other']);
  });

  it('a project only counts comments on artifacts the viewer can see', async () => {
    await setup();
    // m sees design (editor) but not infra; nothing from infra may leak into what m sees.
    const items = Object.fromEntries((await browseEntity(ctx, A('m'), { entityId: 'e1' })).map((i) => [`${i.type}:${i.title}`, i]));
    expect(items['project:infra']).toBeUndefined();
    expect(items['project:design']).toMatchObject({ openComments: 1 });
  });

  it('archived projects are hidden unless asked for, and flagged', async () => {
    const { setProjectArchived } = await import('@/domain/projects');
    await setProjectArchived(ctx, A('ea'), { projectId: 'infra', archived: true });
    expect(await titles('ea', {})).not.toContain('project:infra');
    const shown = await byTitle({ archived: true });
    expect(shown['project:infra']).toMatchObject({ archived: true });
    expect(shown['project:design']).toMatchObject({ archived: false });
  });
});
