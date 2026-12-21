import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { deleteArtifact, publishArtifact } from '@/domain/artifacts';
import { listLibrary } from '@/domain/library';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
const f = [{ path: 'index.html', content: 'x', encoding: 'utf8' as const }];

beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  for (const u of ['me', 'other']) await s.user(u);
  await s.entity('e1', 'other');
  await s.entity('e2', 'other');
  await s.member('e1', 'me');
  await s.member('e1', 'other');
  await s.member('e2', 'other');
  await s.project('mine', 'e1', 'me');
  await s.share('project', 'mine', 'me', 'owner');
  await s.project('theirs', 'e1', 'other');
  await s.share('project', 'theirs', 'other', 'owner');
  await s.share('project', 'theirs', 'me', 'editor');
  await s.project('hidden', 'e1', 'other');
  await s.share('project', 'hidden', 'other', 'owner');
  await s.project('ext', 'e2', 'other');
  await s.share('project', 'ext', 'other', 'owner');
  await s.share('project', 'ext', 'me', 'viewer'); // shared from an entity I'm not a member of
});
afterEach(async () => cleanup());

const titles = (xs: { title: string }[]) => xs.map((x) => x.title).sort();
const names = (xs: { name: string }[]) => xs.map((x) => x.name).sort();

describe('listLibrary', () => {
  it('created by me: my projects and artifacts I published (any project, loose), not deleted ones', async () => {
    await publishArtifact(ctx, { userId: 'me' }, { entityId: 'e1', projectId: 'mine', title: 'In mine', kind: 'html', files: f });
    await publishArtifact(ctx, { userId: 'me' }, { entityId: 'e1', projectId: 'theirs', title: 'In theirs', kind: 'html', files: f });
    await publishArtifact(ctx, { userId: 'me' }, { entityId: 'e1', title: 'Loose mine', kind: 'html', files: f });
    const gone = await publishArtifact(ctx, { userId: 'me' }, { entityId: 'e1', title: 'Deleted', kind: 'html', files: f });
    await deleteArtifact(ctx, { userId: 'me' }, gone.artifact.id);
    await publishArtifact(ctx, { userId: 'other' }, { entityId: 'e1', projectId: 'theirs', title: 'By other', kind: 'html', files: f });

    const lib = await listLibrary(ctx, { userId: 'me' });
    expect(names(lib.created.projects)).toEqual(['mine']);
    expect(lib.created.projects[0].archived).toBe(false);
    await ctx.db.updateTable('projects').set({ archived_at: new Date().toISOString() }).where('id', '=', 'mine').execute();
    expect((await listLibrary(ctx, { userId: 'me' })).created.projects[0].archived).toBe(true); // flagged, still listed
    expect(titles(lib.created.artifacts)).toEqual(['In mine', 'In theirs', 'Loose mine']);
    const inTheirs = lib.created.artifacts.find((a) => a.title === 'In theirs')!;
    expect(inTheirs).toMatchObject({ entitySlug: 'e1', projectName: 'theirs', kind: 'html' });
  });

  it('created by me hides items I can no longer see', async () => {
    await publishArtifact(ctx, { userId: 'me' }, { entityId: 'e1', projectId: 'theirs', title: 'Lost', kind: 'html', files: f });
    await ctx.db.deleteFrom('share_members').where('target_id', '=', 'theirs').where('user_id', '=', 'me').execute();
    const lib = await listLibrary(ctx, { userId: 'me' });
    expect(lib.created.artifacts).toEqual([]);
  });

  it('shared with me: projects and loose artifacts others created that are shared with me, across entities', async () => {
    const loose = await publishArtifact(ctx, { userId: 'other' }, { entityId: 'e1', title: 'Their loose', kind: 'markdown', files: [{ path: 'index.md', content: '#', encoding: 'utf8' }] });
    await seed(ctx.db).share('artifact', loose.artifact.id, 'me', 'commenter');
    await publishArtifact(ctx, { userId: 'other' }, { entityId: 'e1', title: 'Not shared', kind: 'html', files: f });

    const lib = await listLibrary(ctx, { userId: 'me' });
    expect(names(lib.shared.projects)).toEqual(['ext', 'theirs']);
    expect(lib.shared.projects.find((p) => p.name === 'ext')).toMatchObject({ entitySlug: 'e2', role: 'viewer' });
    expect(lib.shared.artifacts).toEqual([expect.objectContaining({ title: 'Their loose', role: 'commenter', entitySlug: 'e1' })]);
  });

  it('read-scoped or narrowed tokens see only their scope', async () => {
    const lib = await listLibrary(ctx, { userId: 'me', tokenId: 't', tokenEntityId: 'e2' });
    expect(names(lib.shared.projects)).toEqual(['ext']);
    expect(lib.created.projects).toEqual([]);
  });
});
