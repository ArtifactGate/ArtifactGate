import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { publishArtifact, updateArtifact } from '@/domain/artifacts';
import { NotFound } from '@/domain/errors';
import { verifyContentToken } from '@/content/token';
import { loadViewer } from '@/content/viewer';
import { updateEntitySettings } from '@/domain/entities';
import { watermarkCss, watermarkLine, watermarkText, watermarkTile } from '@/web/viewer/watermark';
import { seed, testCtx } from '../helpers/seed';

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

describe('watermark', () => {
  it('is off by default; when an entity admin turns it on, each viewer gets their own name and email', async () => {
    expect((await loadViewer(ctx, { userId: 'v' }, { artifactId })).watermark).toBeNull();
    await expect(updateEntitySettings(ctx, { userId: 'm' }, 'e1', { watermark: true })).rejects.toThrow(/only entity admins/);
    await ctx.db.updateTable('entity_members').set({ role: 'admin' }).where('user_id', '=', 'm').execute();
    await updateEntitySettings(ctx, { userId: 'm' }, 'e1', { watermark: true });
    await ctx.db.updateTable('users').set({ name: 'Vera Viewer' }).where('id', '=', 'v').execute();
    const email = (await ctx.db.selectFrom('users').select('email').where('id', '=', 'v').executeTakeFirstOrThrow()).email;
    expect((await loadViewer(ctx, { userId: 'v' }, { artifactId })).watermark).toBe(`Vera Viewer · ${email}`);
    expect((await loadViewer(ctx, { userId: 'm' }, { artifactId })).watermark).toContain('m');
    const audit = await ctx.db.selectFrom('audit_events').select(['action', 'metadata']).where('action', '=', 'entity.updated').execute();
    expect(audit.map((a) => JSON.parse(a.metadata ?? '{}'))).toContainEqual({ watermark: true });
    await updateEntitySettings(ctx, { userId: 'm' }, 'e1', { watermark: false });
    expect((await loadViewer(ctx, { userId: 'v' }, { artifactId })).watermark).toBeNull();
  });

  it('names the viewer once when the name is the email, adds the UTC minute, and escapes the tile', () => {
    expect(watermarkText({ name: 'a@x.io', email: 'a@x.io' })).toBe('a@x.io');
    expect(watermarkText({ name: ' ', email: 'a@x.io' })).toBe('a@x.io');
    expect(watermarkLine('Ann · a@x.io', new Date('2026-12-17T14:05:59Z'))).toBe('Ann · a@x.io · 2026-12-17 14:05 UTC');
    const svg = decodeURIComponent(watermarkTile('<b>"x" & y</b>').url);
    expect(svg).toContain('&#60;b&#62;&#34;x&#34; &#38; y&#60;/b&#62;');
    expect(svg).not.toContain('<b>');
    // One row per " · " part, so a long line doesn't run into its neighbours.
    const rows = decodeURIComponent(watermarkTile('Ann Example · ann.example@very-long-company-domain.example · 2026-12-17 14:05 UTC').url);
    expect([...rows.matchAll(/<tspan[^>]*>([^<]*)<\/tspan>/g)].map((m) => m[1])).toEqual(['Ann Example', 'ann.example@very-long-company-domain.example', '2026-12-17 14:05 UTC']);
    // Every declaration !important (no stylesheet can hide it); the page's layer sits half a tile off the viewer's.
    const css = watermarkCss({ url: 'url("x")', width: 400, height: 240 }, { position: 'fixed', offset: true });
    expect(css.split(';').every((d) => d.endsWith('!important'))).toBe(true);
    expect(css).toContain('background-position:200px 120px!important');
    expect(watermarkCss({ url: 'url("x")', width: 400, height: 240 }, { position: 'absolute', z: 5 })).toContain('z-index:5!important');
  });
});
