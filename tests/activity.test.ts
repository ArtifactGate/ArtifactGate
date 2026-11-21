import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { listActivity } from '@/domain/activity';
import { publishArtifact, restoreVersion, updateArtifact } from '@/domain/artifacts';
import { addComment, deleteComment, replyComment, setResolved } from '@/domain/comments';
import { NotFound } from '@/domain/errors';
import { seed, testCtx } from './helpers/seed';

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
