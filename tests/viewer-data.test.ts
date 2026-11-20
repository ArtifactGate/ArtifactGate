import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { publishArtifact, updateArtifact } from '@/domain/artifacts';
import { NotFound } from '@/domain/errors';
import { verifyContentToken } from '@/content/token';
import { loadViewer } from '@/content/viewer';
import { seed, testCtx } from './helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
let artifactId: string;
beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  for (const u of ['m', 'v', 'stranger']) await s.user(u);
  await s.entity('e1', 'm');
  await s.member('e1', 'm');
  await s.project('p1', 'e1', 'm');
  await s.share('project', 'p1', 'm', 'editor');
  await s.share('project', 'p1', 'v', 'viewer');
  const f = (b: string) => [{ path: 'index.html', content: b, encoding: 'utf8' as const }];
  ({ artifact: { id: artifactId } } = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'Plan', kind: 'html', files: f('1') }));
  await updateArtifact(ctx, { userId: 'm' }, { artifactId, files: f('2'), message: 'second' });
  await updateArtifact(ctx, { userId: 'm' }, { artifactId, files: f('3'), message: 'third' });
});
afterEach(async () => cleanup());

describe('loadViewer', () => {
  it('returns versions newest first, breadcrumb, role, and frameSrc for the current version', async () => {
    const v = await loadViewer(ctx, { userId: 'v' }, { artifactId });
    expect(v.version.number).toBe(3);
    expect(v.versions.map((x) => x.number)).toEqual([3, 2, 1]);
    expect(v.versions[0]).toMatchObject({ message: 'third', author: 'm' });
    expect(v.breadcrumb).toEqual({ entity: { slug: 'e1', name: 'e1' }, project: { id: 'p1', slug: 'p1', name: 'p1', archived_at: null } });
    expect(v.role).toBe('viewer');
    const m = new RegExp(`^http://v-${v.version.id}\\.content\\.localhost:3000/t/([A-Za-z0-9_-]+)/$`).exec(v.frameSrc);
    expect(m).not.toBeNull();
    expect(verifyContentToken(ctx.config.appSecret, m![1], { versionId: v.version.id })).toEqual({ userId: 'v' });
  });

  it('frameSrc follows the requested version', async () => {
    const v = await loadViewer(ctx, { userId: 'v' }, { artifactId, version: 1 });
    expect(v.version.number).toBe(1);
    expect(v.frameSrc).toContain(`v-${v.version.id}.`);
  });

  it('pages: one-file artifact lists just the entry; multi-file lists documents only', async () => {
    expect((await loadViewer(ctx, { userId: 'v' }, { artifactId })).pages).toEqual(['index.html']);
    const files = [
      { path: 'index.md', content: '# Start', encoding: 'utf8' as const },
      { path: 'install.md', content: '# Install', encoding: 'utf8' as const },
      { path: 'logo.png', content: 'eA==', encoding: 'base64' as const },
    ];
    const { artifact } = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'Guide', kind: 'markdown', files });
    expect((await loadViewer(ctx, { userId: 'v' }, { artifactId: artifact.id })).pages).toEqual(['index.md', 'install.md']);
  });

  it('stranger → NotFound', async () => {
    await expect(loadViewer(ctx, { userId: 'stranger' }, { artifactId })).rejects.toBeInstanceOf(NotFound);
  });

  it('?v=99 → NotFound', async () => {
    await expect(loadViewer(ctx, { userId: 'v' }, { artifactId, version: 99 })).rejects.toBeInstanceOf(NotFound);
  });
});
