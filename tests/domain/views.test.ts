import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { publishArtifact, updateArtifact } from '@/domain/artifacts';
import { Forbidden, NotFound } from '@/domain/errors';
import { createPublicLink, publicLinkTarget, PUBLIC_PRINCIPAL, setPublicLinksAllowed } from '@/domain/public-links';
import { pruneViews, recordView, viewStats } from '@/domain/views';
import { serveContentFile } from '@/content/serve';
import { mintContentToken } from '@/content/token';
import { runGc } from '@/jobs/gc';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
let site: { id: string; versionId: string };
beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  for (const u of ['admin', 'owner', 'editor', 'viewer']) await s.user(u);
  await s.entity('e1', 'admin');
  await s.member('e1', 'admin', 'admin');
  await s.project('p1', 'e1', 'admin');
  await s.share('project', 'p1', 'owner', 'owner');
  await s.share('project', 'p1', 'editor', 'editor');
  await s.share('project', 'p1', 'viewer', 'viewer');
  const r = await publishArtifact(ctx, { userId: 'owner' }, { entityId: 'e1', projectId: 'p1', title: 'Report', kind: 'html', files: [
    { path: 'index.html', content: '<h1>r</h1>', encoding: 'utf8' }, { path: 'data.json', content: '{}', encoding: 'utf8' }, { path: 'more.html', content: 'x', encoding: 'utf8' },
  ] });
  site = { id: r.artifact.id, versionId: r.version.id };
});
afterEach(async () => cleanup());

const open = (versionId: string, userId: string, path = '') =>
  serveContentFile(ctx, { versionId, token: mintContentToken(ctx.config.appSecret, { versionId, userId }), path });
const DAY = 86_400_000;

describe('per-view analytics', () => {
  it('opening the artifact counts a view; its own pages and data files do not; people and versions are told apart', async () => {
    await open(site.versionId, 'viewer');
    await open(site.versionId, 'viewer', 'data.json');
    await open(site.versionId, 'viewer', 'more.html');
    await open(site.versionId, 'viewer');
    await open(site.versionId, 'editor');
    const v2 = await updateArtifact(ctx, { userId: 'owner' }, { artifactId: site.id, files: [{ path: 'index.html', content: 'v2', encoding: 'utf8' }] });
    await open(v2.id, 'viewer');
    await open(site.versionId, 'stranger'); // no access: 404, not counted
    const s = await viewStats(ctx, { userId: 'owner' }, site.id);
    expect(s.totals).toEqual({ views: 4, viewers: 2, publicViews: 0 });
    expect(s.days).toHaveLength(30);
    expect(s.days.at(-1)).toMatchObject({ views: 4, viewers: 2 });
    expect(s.people.map((p) => [p.userId, p.views, p.lastVersion])).toEqual(expect.arrayContaining([['viewer', 3, 2], ['editor', 1, 1]]));
  });

  it('a text file artifact counts when it opens at its own path; public-link visits count together', async () => {
    const f = await publishArtifact(ctx, { userId: 'owner' }, { entityId: 'e1', projectId: 'p1', title: 'Numbers', kind: 'file', files: [{ path: 'q4.csv', content: 'a,b', encoding: 'utf8' }] });
    await open(f.version.id, 'viewer', 'q4.csv');
    expect((await viewStats(ctx, { userId: 'owner' }, f.artifact.id)).totals.views).toBe(1);

    await setPublicLinksAllowed(ctx, { userId: 'admin' }, 'e1', true);
    const url = (await createPublicLink(ctx, { userId: 'owner' }, site.id)).url;
    const t = (await publicLinkTarget(ctx, url.slice(url.lastIndexOf('/') + 1)))!;
    for (let i = 0; i < 3; i++) await open(t.versionId, `${PUBLIC_PRINCIPAL}${t.linkId}`);
    const s = await viewStats(ctx, { userId: 'owner' }, site.id);
    expect(s.totals).toEqual({ views: 3, viewers: 0, publicViews: 3 });
    expect(s.people).toEqual([]);
  });

  it('editors and owners only; the window is 30 days; old counts are pruned with the audit retention', async () => {
    await expect(viewStats(ctx, { userId: 'viewer' }, site.id)).rejects.toBeInstanceOf(Forbidden);
    await expect(viewStats(ctx, { userId: 'nobody' }, site.id)).rejects.toBeInstanceOf(NotFound);
    const now = Date.parse('2026-11-24T12:00:00Z');
    await recordView(ctx, { artifactId: site.id, version: 1, viewer: { userId: 'viewer' }, now: now - 29 * DAY });
    await recordView(ctx, { artifactId: site.id, version: 1, viewer: { userId: 'viewer' }, now: now - 31 * DAY });
    const s = await viewStats(ctx, { userId: 'editor' }, site.id, now);
    expect(s.totals.views).toBe(1);
    expect(s.days[0]).toEqual({ day: '2026-10-26', views: 1, viewers: 1 });
    expect(await pruneViews(ctx, now + 400 * DAY)).toBe(2);
    await recordView(ctx, { artifactId: site.id, version: 1, viewer: 'public', now: Date.now() - (ctx.config.auditRetentionDays + 2) * DAY });
    await runGc(ctx);
    expect(await ctx.db.selectFrom('artifact_views').selectAll().execute()).toEqual([]);
  });

  it('the counted entry is revalidated every time (a cached open would go uncounted); other files cache as before', async () => {
    expect((await open(site.versionId, 'viewer')).headers.get('cache-control')).toBe('private, no-cache');
    expect((await open(site.versionId, 'viewer', 'data.json')).headers.get('cache-control')).toBe('private, max-age=300');
  });

  it('a failing count never costs the page', async () => {
    await recordView(ctx, { artifactId: 'no-such-artifact', version: 1, viewer: { userId: 'viewer' } }); // FK fails: logged, not thrown
    expect((await open(site.versionId, 'viewer')).status).toBe(200);
  });
});
