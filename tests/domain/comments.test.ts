import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { deleteArtifact, publishArtifact, updateArtifact, type FileInput } from '@/domain/artifacts';
import { addComment, deleteComment, editComment, listThreads, replyComment, resolveThreads, setResolved } from '@/domain/comments';
import { Forbidden, InvalidInput, NotFound } from '@/domain/errors';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
let artifactId: string;
const html = (b: string): FileInput[] => [{ path: 'index.html', content: b, encoding: 'utf8' }];
const A = (u: string) => ({ userId: u });

beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  for (const u of ['own', 'com', 'view', 'com2', 'ea', 'stranger']) await s.user(u);
  await s.entity('e1', 'own');
  for (const u of ['own', 'com', 'view', 'com2']) await s.member('e1', u);
  await s.member('e1', 'ea', 'admin');
  await s.project('p1', 'e1', 'own');
  await s.share('project', 'p1', 'own', 'owner');
  await s.share('project', 'p1', 'com', 'commenter');
  await s.share('project', 'p1', 'com2', 'commenter');
  await s.share('project', 'p1', 'view', 'viewer');
  ({ artifact: { id: artifactId } } = await publishArtifact(ctx, A('own'), { entityId: 'e1', projectId: 'p1', title: 'Plan', kind: 'html', files: html('<p>The quick brown fox jumps</p>') }));
});
afterEach(async () => cleanup());

describe('point/region anchors on images', () => {
  const png = { path: 'shot.png', content: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'), encoding: 'base64' as const };
  it('take a clamped region on a raster image only, and follow the image across versions', async () => {
    const { artifact } = await publishArtifact(ctx, A('own'), { entityId: 'e1', projectId: 'p1', title: 'Shot', kind: 'file', files: [png] });
    const id = artifact.id;
    await addComment(ctx, A('com'), { artifactId: id, body: 'this button', anchor: { file: 'shot.png', region: { x: 0.1, y: 0.2, w: 0.3, h: 0.123456 } } });
    await addComment(ctx, A('com'), { artifactId: id, body: 'here', anchor: { file: 'shot.png', region: { x: 0.5, y: 0.5, w: 0, h: 0 } } });
    for (const region of [{ x: -0.1, y: 0, w: 0, h: 0 }, { x: 0.9, y: 0, w: 0.5, h: 0 }, { x: Number.NaN, y: 0, w: 0, h: 0 }, { x: '0.1', y: 0, w: 0, h: 0 }]) {
      await expect(addComment(ctx, A('com'), { artifactId: id, body: 'x', anchor: { file: 'shot.png', region } as never })).rejects.toBeInstanceOf(InvalidInput);
    }
    await expect(addComment(ctx, A('com'), { artifactId: id, body: 'x', anchor: { file: 'shot.png', quote: 'q', region: { x: 0, y: 0, w: 0, h: 0 } } as never })).rejects.toBeInstanceOf(InvalidInput);
    // Not on HTML text.
    await expect(addComment(ctx, A('com'), { artifactId, body: 'x', anchor: { file: 'index.html', region: { x: 0, y: 0, w: 0, h: 0 } } })).rejects.toThrow(/only for image file artifacts/);
    // Not on SVG (a document), nor on an image inside a site (no image page to pin it on).
    const svg = await publishArtifact(ctx, A('own'), { entityId: 'e1', projectId: 'p1', title: 'Svg', kind: 'file', files: [{ path: 'd.svg', content: '<svg xmlns="http://www.w3.org/2000/svg"/>', encoding: 'utf8' }] });
    await expect(addComment(ctx, A('com'), { artifactId: svg.artifact.id, body: 'x', anchor: { file: 'd.svg', region: { x: 0, y: 0, w: 0, h: 0 } } })).rejects.toBeInstanceOf(InvalidInput);
    const site = await publishArtifact(ctx, A('own'), { entityId: 'e1', projectId: 'p1', title: 'Site', kind: 'html', files: [...html('<p>x</p>'), png] });
    await expect(addComment(ctx, A('com'), { artifactId: site.artifact.id, body: 'x', anchor: { file: 'shot.png', region: { x: 0, y: 0, w: 0, h: 0 } } })).rejects.toBeInstanceOf(InvalidInput);
    let threads = await listThreads(ctx, A('view'), { artifactId: id });
    expect(threads.map((t) => [t.root.anchor, t.anchorFound])).toEqual([
      [{ file: 'shot.png', region: { x: 0.1, y: 0.2, w: 0.3, h: 0.1235 } }, true],
      [{ file: 'shot.png', region: { x: 0.5, y: 0.5, w: 0, h: 0 } }, true],
    ]);
    await updateArtifact(ctx, A('own'), { artifactId: id, files: [{ ...png, path: 'other.png' }] });
    threads = await listThreads(ctx, A('view'), { artifactId: id });
    expect(threads.every((t) => t.anchorFound === false)).toBe(true);
  });
});

describe('resolve several threads', () => {
  it('resolves every open thread visible on the version (or the given ids), commenter+, audited per thread', async () => {
    const t1 = await addComment(ctx, A('com'), { artifactId, body: 'one' });
    const t2 = await addComment(ctx, A('com'), { artifactId, body: 'two' });
    const t3 = await addComment(ctx, A('com'), { artifactId, body: 'three' });
    await replyComment(ctx, A('com2'), { commentId: t1.id, body: 'reply' });
    await setResolved(ctx, A('com'), { commentId: t3.id, resolved: true });
    await expect(resolveThreads(ctx, A('view'), { artifactId })).rejects.toBeInstanceOf(Forbidden);
    await expect(resolveThreads(ctx, A('stranger'), { artifactId })).rejects.toBeInstanceOf(NotFound);
    // Only given ids of this artifact count.
    expect(await resolveThreads(ctx, A('com'), { artifactId, commentIds: [t2.id, 'nope'] })).toEqual({ resolved: [t2.id] });
    expect((await resolveThreads(ctx, A('com2'), { artifactId })).resolved).toEqual([t1.id]); // replies and resolved ones untouched
    expect((await listThreads(ctx, A('own'), { artifactId, unresolvedOnly: true }))).toEqual([]);
    const audits = await ctx.db.selectFrom('audit_events').select('target_id').where('action', '=', 'comment.resolved').execute();
    expect(audits.map((a) => a.target_id).sort()).toEqual([t1.id, t2.id, t3.id].sort());
    // A thread started on a later version isn't visible on v1, so "all on v1" leaves it.
    await updateArtifact(ctx, A('own'), { artifactId, files: html('<p>v2</p>') });
    const later = await addComment(ctx, A('com'), { artifactId, body: 'on v2' });
    expect((await resolveThreads(ctx, A('com'), { artifactId, version: 1 })).resolved).toEqual([]);
    expect((await resolveThreads(ctx, A('com'), { artifactId })).resolved).toEqual([later.id]);
    await expect(resolveThreads(ctx, { userId: 'com', tokenId: 't', tokenScope: 'read' }, { artifactId })).rejects.toBeInstanceOf(Forbidden);
  });
});

describe('comment access', () => {
  it('commenter posts; viewer reads but cannot post; stranger gets NotFound', async () => {
    await addComment(ctx, A('com'), { artifactId, body: 'Looks good' });
    await expect(addComment(ctx, A('view'), { artifactId, body: 'x' })).rejects.toBeInstanceOf(Forbidden);
    await expect(addComment(ctx, A('stranger'), { artifactId, body: 'x' })).rejects.toBeInstanceOf(NotFound);
    const threads = await listThreads(ctx, A('view'), { artifactId });
    expect(threads).toHaveLength(1);
    expect(threads[0].root).toMatchObject({ bodyText: 'Looks good', author: { id: 'com', name: 'com' }, canEdit: false, canDelete: false });
    await expect(listThreads(ctx, A('stranger'), { artifactId })).rejects.toBeInstanceOf(NotFound);
  });

  it('read-scoped token cannot post', async () => {
    await expect(addComment(ctx, { userId: 'com', tokenId: 't', tokenScope: 'read' }, { artifactId, body: 'x' })).rejects.toBeInstanceOf(Forbidden);
  });

  it('deleted artifact → NotFound for reading and posting', async () => {
    await addComment(ctx, A('com'), { artifactId, body: 'x' });
    await deleteArtifact(ctx, A('own'), artifactId);
    await expect(listThreads(ctx, A('own'), { artifactId })).rejects.toBeInstanceOf(NotFound);
    await expect(addComment(ctx, A('own'), { artifactId, body: 'x' })).rejects.toBeInstanceOf(NotFound);
  });
});

describe('threads', () => {
  it('reply to a reply attaches to the root', async () => {
    const root = await addComment(ctx, A('com'), { artifactId, body: 'root' });
    const r1 = await replyComment(ctx, A('own'), { commentId: root.id, body: 'r1' });
    const r2 = await replyComment(ctx, A('com2'), { commentId: r1.id, body: 'r2' });
    expect(r2.parent_id).toBe(root.id);
    const [t] = await listThreads(ctx, A('own'), { artifactId });
    expect(t.replies.map((r) => r.bodyText)).toEqual(['r1', 'r2']);
  });

  it('only the author edits; edited_at set', async () => {
    const c = await addComment(ctx, A('com'), { artifactId, body: 'v1' });
    await expect(editComment(ctx, A('own'), { commentId: c.id, body: 'hack' })).rejects.toBeInstanceOf(Forbidden);
    await editComment(ctx, A('com'), { commentId: c.id, body: '**v2**' });
    const [t] = await listThreads(ctx, A('com'), { artifactId });
    expect(t.root).toMatchObject({ bodyText: '**v2**', canEdit: true });
    expect(t.root.bodyHtml).toContain('<strong>v2</strong>');
    expect(t.root.editedAt).not.toBeNull();
  });

  it('delete rules: author or owner/entity admin; root with replies is soft-deleted', async () => {
    const root = await addComment(ctx, A('com'), { artifactId, body: 'root' });
    const reply = await replyComment(ctx, A('com2'), { commentId: root.id, body: 'reply' });
    await expect(deleteComment(ctx, A('com2'), root.id)).rejects.toBeInstanceOf(Forbidden);
    await deleteComment(ctx, A('own'), root.id); // project owner
    const [t] = await listThreads(ctx, A('com'), { artifactId });
    expect(t.root).toMatchObject({ deleted: true, bodyText: '', bodyHtml: '' });
    expect(t.replies).toHaveLength(1);
    await deleteComment(ctx, A('com2'), reply.id); // author hard-deletes reply
    expect((await listThreads(ctx, A('com'), { artifactId })).some((x) => x.root.id === root.id)).toBe(false); // empty deleted thread goes away
    const lone = await addComment(ctx, A('com'), { artifactId, body: 'lone' });
    await deleteComment(ctx, A('ea'), lone.id); // entity admin, no replies → gone
    expect((await listThreads(ctx, A('com'), { artifactId })).some((x) => x.root.id === lone.id)).toBe(false);
  });

  it('resolve/reopen root only; unresolvedOnly filter; unresolved sort first', async () => {
    const a = await addComment(ctx, A('com'), { artifactId, body: 'a' });
    const b = await addComment(ctx, A('com'), { artifactId, body: 'b' });
    const reply = await replyComment(ctx, A('com'), { commentId: a.id, body: 'r' });
    await expect(setResolved(ctx, A('com'), { commentId: reply.id, resolved: true })).rejects.toBeInstanceOf(InvalidInput);
    await expect(setResolved(ctx, A('view'), { commentId: a.id, resolved: true })).rejects.toBeInstanceOf(Forbidden);
    await setResolved(ctx, A('com2'), { commentId: a.id, resolved: true });
    expect((await listThreads(ctx, A('com'), { artifactId })).map((t) => t.root.id)).toEqual([b.id, a.id]);
    expect((await listThreads(ctx, A('com'), { artifactId, unresolvedOnly: true })).map((t) => t.root.id)).toEqual([b.id]);
    await setResolved(ctx, A('com'), { commentId: a.id, resolved: false });
    expect(await listThreads(ctx, A('com'), { artifactId, unresolvedOnly: true })).toHaveLength(2);
  });

  it('carries forward to later versions; anchorFound tracks the quote', async () => {
    await addComment(ctx, A('com'), { artifactId, body: 'fox?', anchor: { file: 'index.html', quote: 'brown fox' } });
    await updateArtifact(ctx, A('own'), { artifactId, files: html('<p>The quick brown fox leaps</p>') });
    await updateArtifact(ctx, A('own'), { artifactId, files: html('<p>A slow red dog</p>') });
    const v2 = await listThreads(ctx, A('com'), { artifactId, version: 2 });
    expect(v2[0]).toMatchObject({ onVersion: 1, anchorFound: true });
    const v3 = await listThreads(ctx, A('com'), { artifactId });
    expect(v3[0]).toMatchObject({ onVersion: 1, anchorFound: false });
    await addComment(ctx, A('com'), { artifactId, version: 3, body: 'later' });
    expect((await listThreads(ctx, A('com'), { artifactId, version: 1 })).map((t) => t.root.bodyText)).toEqual(['fox?']);
  });

  it('validates body and anchor', async () => {
    await expect(addComment(ctx, A('com'), { artifactId, body: '   ' })).rejects.toBeInstanceOf(InvalidInput);
    await expect(addComment(ctx, A('com'), { artifactId, body: 'x'.repeat(10_001) })).rejects.toBeInstanceOf(InvalidInput);
    await expect(addComment(ctx, A('com'), { artifactId, body: 'x', anchor: { file: 'nope.html', quote: 'q' } })).rejects.toBeInstanceOf(InvalidInput);
    await expect(addComment(ctx, A('com'), { artifactId, body: 'x', anchor: { file: 'index.html', quote: '' } })).rejects.toBeInstanceOf(InvalidInput);
    await expect(addComment(ctx, A('com'), { artifactId, body: 'x', anchor: { file: 'index.html', quote: 'q'.repeat(501) } })).rejects.toBeInstanceOf(InvalidInput);
    await expect(addComment(ctx, A('com'), { artifactId, body: 'x', version: 9 })).rejects.toBeInstanceOf(NotFound);
  });

  it('writes audit rows', async () => {
    const c = await addComment(ctx, A('com'), { artifactId, body: 'x' });
    await editComment(ctx, A('com'), { commentId: c.id, body: 'y' });
    await setResolved(ctx, A('com'), { commentId: c.id, resolved: true });
    await setResolved(ctx, A('com'), { commentId: c.id, resolved: false });
    await deleteComment(ctx, A('com'), c.id);
    const actions = (await ctx.db.selectFrom('audit_events').select('action').where('target_id', '=', c.id).execute()).map((r) => r.action).sort();
    expect(actions).toEqual(['comment.created', 'comment.deleted', 'comment.edited', 'comment.reopened', 'comment.resolved']);
  });

  it('anchorFound matches rendered text, not raw source (inline markup, entities, wrapping, markdown)', async () => {
    const html = (b: string): FileInput[] => [{ path: 'index.html', content: b, encoding: 'utf8' }];
    const { artifact } = await publishArtifact(ctx, A('own'), { entityId: 'e1', projectId: 'p1', title: 'Markup', kind: 'html', files: html(
      '<p>The <strong>key</strong> point</p>\n<p>Fish &amp; chips</p>\n<p>a long\n   wrapped line</p><script>var hidden = "secret phrase"</script>',
    ) });
    for (const quote of ['The key point', 'Fish & chips', 'a long wrapped line']) {
      await addComment(ctx, A('com'), { artifactId: artifact.id, body: quote, anchor: { file: 'index.html', quote } });
    }
    await addComment(ctx, A('com'), { artifactId: artifact.id, body: 'script text', anchor: { file: 'index.html', quote: 'secret phrase' } });
    const found = Object.fromEntries((await listThreads(ctx, A('com'), { artifactId: artifact.id })).map((t) => [t.root.bodyText, t.anchorFound]));
    expect(found).toEqual({ 'The key point': true, 'Fish & chips': true, 'a long wrapped line': true, 'script text': false });

    const { artifact: md } = await publishArtifact(ctx, A('own'), { entityId: 'e1', projectId: 'p1', title: 'Md', kind: 'markdown', files: [{ path: 'index.md', content: 'Ship **diff** first\n', encoding: 'utf8' }] });
    await addComment(ctx, A('com'), { artifactId: md.id, body: 'md', anchor: { file: 'index.md', quote: 'Ship diff first' } });
    expect((await listThreads(ctx, A('com'), { artifactId: md.id }))[0].anchorFound).toBe(true);
  });
});

