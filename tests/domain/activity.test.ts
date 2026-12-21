import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { artifactPulse, listActivity } from '@/domain/activity';
import { publishArtifact, restoreVersion, updateArtifact } from '@/domain/artifacts';
import { addComment, deleteComment, editComment, replyComment, setResolved } from '@/domain/comments';
import { createSession, getSessionUser } from '@/auth/sessions';
import { clearAllDrafts, draftKey, readDraft, writeDraft } from '@/web/viewer/drafts';
import { NotFound } from '@/domain/errors';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  for (const u of ['own', 'rev', 'stranger']) await s.user(u);
  await s.entity('e1', 'own');
  await s.member('e1', 'own', 'admin');
});
afterEach(async () => cleanup());

const tick = () => new Promise((r) => setTimeout(r, 5)); // distinct timestamps for a stable order

describe('listActivity', () => {
  it('versions, restores, comments, replies and resolutions, newest first; deleted comments show no text', async () => {
    const { artifact } = await publishArtifact(ctx, { userId: 'own' }, { entityId: 'e1', title: 'Plan', kind: 'markdown', files: [{ path: 'index.md', content: '# a', encoding: 'utf8' }], message: 'first' });
    await ctx.db.insertInto('share_members').values({ target_type: 'artifact', target_id: artifact.id, user_id: 'rev', role: 'commenter', source: 'direct', created_at: new Date().toISOString() }).execute();
    await tick();
    const c = await addComment(ctx, { userId: 'rev' }, { artifactId: artifact.id, body: 'Please fix the intro' });
    await tick();
    const r = await replyComment(ctx, { userId: 'own' }, { commentId: c.id, body: 'done' });
    await tick();
    await updateArtifact(ctx, { userId: 'own', tokenId: 'agent-token', tokenScope: 'write' }, { artifactId: artifact.id, files: [{ path: 'index.md', content: '# b', encoding: 'utf8' }], message: 'intro fixed' });
    await tick();
    await setResolved(ctx, { userId: 'rev' }, { commentId: c.id, resolved: true });
    await tick();
    await restoreVersion(ctx, { userId: 'own' }, { artifactId: artifact.id, version: 1 });
    await deleteComment(ctx, { userId: 'rev' }, c.id); // a thread start with replies is blanked, not removed

    const a = await listActivity(ctx, { userId: 'rev' }, { artifactId: artifact.id });
    expect(a.map((x) => [x.type, x.who, x.version ?? null])).toEqual([
      ['restored', 'own', 3], ['resolved', 'rev', null], ['published', 'own', 2], ['replied', 'own', null], ['commented', 'rev', null], ['published', 'own', 1],
    ]);
    expect(a.find((x) => x.type === 'published' && x.version === 2)).toMatchObject({ viaToken: true, message: 'intro fixed' });
    expect(a.find((x) => x.type === 'commented')).toMatchObject({ commentId: c.id });
    expect(a.find((x) => x.type === 'commented')?.excerpt).toBeUndefined(); // deleted: no text
    expect(a.find((x) => x.type === 'replied')).toMatchObject({ excerpt: 'done', commentId: c.id });
    void r;
  });

  it('needs view access: outsiders get NotFound', async () => {
    const { artifact } = await publishArtifact(ctx, { userId: 'own' }, { entityId: 'e1', title: 'Secret', kind: 'markdown', files: [{ path: 'index.md', content: '# s', encoding: 'utf8' }] });
    await expect(listActivity(ctx, { userId: 'stranger' }, { artifactId: artifact.id })).rejects.toBeInstanceOf(NotFound);
  });
});

describe('artifactPulse (live poll)', () => {
  it('changes when a comment is added, edited, resolved or reopened; reports the latest version', async () => {
    const { artifact } = await publishArtifact(ctx, { userId: 'own' }, { entityId: 'e1', title: 'P', kind: 'markdown', files: [{ path: 'index.md', content: '# a', encoding: 'utf8' }] });
    const own = { userId: 'own' };
    const stamps = [(await artifactPulse(ctx, own, artifact.id)).comments];
    const c = await addComment(ctx, own, { artifactId: artifact.id, body: 'one' });
    stamps.push((await artifactPulse(ctx, own, artifact.id)).comments);
    await tick();
    await editComment(ctx, own, { commentId: c.id, body: 'one!' });
    stamps.push((await artifactPulse(ctx, own, artifact.id)).comments);
    await setResolved(ctx, own, { commentId: c.id, resolved: true });
    stamps.push((await artifactPulse(ctx, own, artifact.id)).comments);
    await setResolved(ctx, own, { commentId: c.id, resolved: false });
    stamps.push((await artifactPulse(ctx, own, artifact.id)).comments);
    expect(new Set(stamps).size).toBe(stamps.length);
    await updateArtifact(ctx, own, { artifactId: artifact.id, files: [{ path: 'index.md', content: '# b', encoding: 'utf8' }] });
    expect((await artifactPulse(ctx, own, artifact.id)).version).toBe(2);
    await expect(artifactPulse(ctx, { userId: 'stranger' }, artifact.id)).rejects.toBeInstanceOf(NotFound);
  });

  it('a poll checks the session without extending it (idle timeout still applies)', async () => {
    const { cookieValue } = await createSession(ctx, 'own');
    const old = new Date(Date.now() - 2 * 3600e3).toISOString();
    await ctx.db.updateTable('sessions').set({ last_seen_at: old }).execute();
    expect(await getSessionUser(ctx, cookieValue, { touch: false })).not.toBeNull();
    expect((await ctx.db.selectFrom('sessions').select('last_seen_at').executeTakeFirstOrThrow()).last_seen_at).toBe(old);
    await getSessionUser(ctx, cookieValue);
    expect((await ctx.db.selectFrom('sessions').select('last_seen_at').executeTakeFirstOrThrow()).last_seen_at).not.toBe(old);
  });
});

describe('comment drafts', () => {
  it('are kept per user and artifact, expire after 14 days, and sign-out clears them all', () => {
    const store = new Map<string, string>();
    const fake = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
    const g = globalThis as unknown as { localStorage?: unknown };
    const prev = g.localStorage;
    g.localStorage = new Proxy(fake, { ownKeys: () => [...store.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) });
    try {
      writeDraft(draftKey('u1', 'a1'), 'half a thought');
      expect(readDraft(draftKey('u1', 'a1'))).toBe('half a thought');
      expect(readDraft(draftKey('u2', 'a1'))).toBe(''); // another person on the same browser
      writeDraft(draftKey('u1', 'a1', 't1'), 'reply draft');
      store.set(draftKey('u1', 'old'), JSON.stringify({ text: 'stale', at: Date.now() - 15 * 24 * 3600e3 }));
      expect(readDraft(draftKey('u1', 'old'))).toBe('');
      writeDraft(draftKey('u1', 'a1'), '   '); // emptied = removed
      expect(store.has(draftKey('u1', 'a1'))).toBe(false);
      store.set('ag:pages-open', '1');
      clearAllDrafts();
      expect([...store.keys()]).toEqual(['ag:pages-open']);
    } finally {
      g.localStorage = prev;
    }
  });
});
