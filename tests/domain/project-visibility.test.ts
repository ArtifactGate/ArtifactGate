import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { getArtifact, listArtifacts, moveArtifact, publishArtifact } from '@/domain/artifacts';
import { browseEntity } from '@/domain/browse';
import { Forbidden, NotFound } from '@/domain/errors';
import { listLibrary } from '@/domain/library';
import { resolveArtifactLink } from '@/domain/links';
import { omniSearch } from '@/domain/search';
import { loadViewer } from '@/content/viewer';
import { seed, testCtx } from '../helpers/seed';

// Someone with a share on one artifact inside a project (ext) never learns the project exists.
let ctx: Ctx;
let cleanup: () => Promise<void>;
let a1: string;
let a2: string;
const ext = { userId: 'ext' };
const m = { userId: 'm' };

beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  await s.user('m'); await s.user('ext');
  await s.entity('e1', 'm');
  await s.member('e1', 'm');
  await s.project('p1', 'e1', 'm');
  await s.share('project', 'p1', 'm', 'owner');
  const files = (b: string) => [{ path: 'index.html', content: `<h1>${b}</h1>`, encoding: 'utf8' as const }];
  a1 = (await publishArtifact(ctx, m, { entityId: 'e1', projectId: 'p1', title: 'Zebra brief', kind: 'html', files: files('zebra') })).artifact.id;
  a2 = (await publishArtifact(ctx, m, { entityId: 'e1', projectId: 'p1', title: 'Sibling', kind: 'html', files: files('sib') })).artifact.id;
  await s.share('artifact', a1, 'ext', 'viewer');
});
afterEach(async () => cleanup());

describe('project hidden from artifact-only users', () => {
  it('getArtifact / viewer show no project; project members still see it', async () => {
    expect((await getArtifact(ctx, ext, { artifactId: a1 })).artifact.project_id).toBeNull();
    const v = await loadViewer(ctx, ext, { artifactId: a1 });
    expect(v.breadcrumb.project).toBeUndefined();
    expect((await loadViewer(ctx, m, { artifactId: a1 })).breadcrumb.project?.slug).toBe('p1');
  });

  it('artifact-level owner of an in-project artifact cannot move it; project owner can', async () => {
    await ctx.db.updateTable('share_members').set({ role: 'owner' }).where('user_id', '=', 'ext').execute();
    expect((await loadViewer(ctx, ext, { artifactId: a1 })).canMove).toBe(false);
    expect((await loadViewer(ctx, m, { artifactId: a1 })).canMove).toBe(true);
  });

  it('move by an artifact-only owner never confirms the project', async () => {
    await ctx.db.updateTable('share_members').set({ role: 'owner' }).where('user_id', '=', 'ext').execute();
    // "No project" looks like a no-op on a loose artifact; the real project id is refused like any other.
    await moveArtifact(ctx, ext, { artifactId: a1, toProjectId: null });
    const err = await moveArtifact(ctx, ext, { artifactId: a1, toProjectId: 'p1' }).catch((e) => e);
    expect(err).toBeInstanceOf(Forbidden);
    expect(String(err.message)).not.toMatch(/project/i);
    expect((await ctx.db.selectFrom('artifacts').select('project_id').where('id', '=', a1).executeTakeFirstOrThrow()).project_id).toBe('p1');
  });

  it('listArtifacts: project_id redacted; filtering by the hidden project returns nothing', async () => {
    expect((await listArtifacts(ctx, ext, { entityId: 'e1' })).map((a) => [a.id, a.project_id])).toEqual([[a1, null]]);
    expect(await listArtifacts(ctx, ext, { entityId: 'e1', projectId: 'p1' })).toEqual([]);
    expect((await listArtifacts(ctx, m, { entityId: 'e1', projectId: 'p1' })).every((a) => a.project_id === 'p1')).toBe(true);
  });

  it('library lists it under shared with me, without project fields', async () => {
    const lib = await listLibrary(ctx, ext);
    expect(lib.shared.projects).toEqual([]);
    expect(lib.shared.artifacts.map((a) => [a.id, a.projectId, a.projectSlug, a.projectName])).toEqual([[a1, null, null, null]]);
  });

  it('search returns the artifact with no project and no project result', async () => {
    const res = await omniSearch(ctx, ext, { q: 'zebra' });
    expect(res.filter((r) => r.type === 'project')).toEqual([]);
    expect(res.find((r) => r.type === 'artifact')).toMatchObject({ projectSlug: null, projectName: null });
  });

  it('browse shows it as an entity-level artifact, no project item', async () => {
    expect((await browseEntity(ctx, ext, { entityId: 'e1' })).map((i) => `${i.type}:${i.title}`)).toEqual(['artifact:Zebra brief']);
  });

  it('relative links to siblings are NotFound for ext, resolve for project members', async () => {
    await expect(resolveArtifactLink(ctx, ext, { artifactId: a1, href: 'sibling.html' })).rejects.toBeInstanceOf(NotFound);
    const slug = (await getArtifact(ctx, m, { artifactId: a2 })).artifact.slug;
    expect(await resolveArtifactLink(ctx, m, { artifactId: a1, href: `${slug}.html` })).toBe(`/e/e1/a/${slug}`);
  });
});
