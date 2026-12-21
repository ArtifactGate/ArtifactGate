import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { publishArtifact, updateArtifact, type FileInput } from '@/domain/artifacts';
import { InvalidInput } from '@/domain/errors';
import { fileView } from '@/content/file-view';
import { loadViewer } from '@/content/viewer';
import { mintContentToken } from '@/content/token';
import { serveContentFile } from '@/content/serve';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  await s.user('m');
  await s.entity('e1', 'm');
  await s.member('e1', 'm', 'admin');
});
afterEach(async () => cleanup());

const b64 = (bytes: number[] | string) => ({ content: Buffer.from(bytes as never).toString('base64'), encoding: 'base64' as const });
const publish = (path: string, bytes: number[] | string, title = path) =>
  publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', title, kind: 'file', files: [{ path, ...b64(bytes) }] });
const serve = async (versionId: string, path = '') =>
  serveContentFile(ctx, { versionId, token: mintContentToken(ctx.config.appSecret, { versionId, userId: 'm' }), path });
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

describe('file artifacts', () => {
  it('hold exactly one file of any type; sites keep their extension list', async () => {
    const two: FileInput[] = [{ path: 'a.png', ...b64(PNG) }, { path: 'b.png', ...b64(PNG) }];
    await expect(publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', title: 'x', kind: 'file', files: two })).rejects.toThrow(/exactly one file/);
    const odd = await publish('data/model.safetensors', [1, 2, 3]);
    expect(odd.artifact.kind).toBe('file');
    await expect(publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', title: 'site', kind: 'html', files: [
      { path: 'index.html', content: 'x', encoding: 'utf8' }, { path: 'tool.exe', content: 'x', encoding: 'utf8' },
    ] })).rejects.toBeInstanceOf(InvalidInput);
    await expect(publish('../evil.png', PNG)).rejects.toBeInstanceOf(InvalidInput); // path rules still apply
  });

  it('a new version may replace the file with another type', async () => {
    const { artifact } = await publish('chart.png', PNG);
    const v2 = await updateArtifact(ctx, { userId: 'm' }, { artifactId: artifact.id, files: [{ path: 'chart.pdf', ...b64('%PDF-1.4') }] });
    expect(v2.number).toBe(2);
    expect((await loadViewer(ctx, { userId: 'm' }, { artifactId: artifact.id })).file).toMatchObject({ name: 'chart.pdf', view: 'pdf' });
    const site = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', title: 'Guide', kind: 'markdown', files: [
      { path: 'index.md', content: '# Welcome', encoding: 'utf8' }, { path: 'setup.md', content: 'intro\n\n## Setting up', encoding: 'utf8' }, { path: 'notes.md', content: 'plain', encoding: 'utf8' },
    ] });
    expect((await loadViewer(ctx, { userId: 'm' }, { artifactId: site.artifact.id })).pageTitles).toEqual({ 'index.md': 'Welcome', 'setup.md': 'Setting up' });
  });

  it('fileView picks the renderer from the content type', () => {
    expect(['image/png', 'audio/mpeg', 'video/mp4'].map(fileView)).toEqual(['media', 'media', 'media']);
    expect(fileView('application/pdf')).toBe('pdf');
    expect(['image/svg+xml', 'text/html; charset=utf-8', 'text/csv; charset=utf-8', 'application/json'].map(fileView)).toEqual(['inline', 'inline', 'inline', 'inline']);
    expect(['application/zip', 'application/octet-stream'].map(fileView)).toEqual(['download', 'download']);
  });

  it('images: the entry is a sandboxed page showing the file; the file itself is served as stored', async () => {
    const { version } = await publish('shots/screen 1.png', PNG, 'Screen <1>');
    const page = await serve(version.id);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(page.headers.get('content-security-policy')).toMatch(/^sandbox /);
    const html = await page.text();
    expect(html).toContain('<img src="./shots/screen%201.png" alt="Screen &#60;1&#62;" draggable="false">');
    // Point/region bridge: posts only to the app origin, names its own file, and can't be broken out of by the path.
    expect(html).toContain(`var O=${JSON.stringify(new URL(ctx.config.appUrl).origin)},F="shots/screen 1.png"`);
    expect(html).toContain("type:'ag:region'");
    const audio = await serve((await publish('a.mp3', 'ID3')).version.id);
    expect(await audio.text()).not.toContain('ag:region');
    const raw = await serve(version.id, 'shots/screen 1.png');
    expect(raw.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await raw.arrayBuffer())).toEqual(Buffer.from(PNG));
  });

  it('PDF: no CSP sandbox (browsers refuse it there), app-only framing, inline, nosniff', async () => {
    const { version } = await publish('report.pdf', '%PDF-1.4 test');
    const res = await serve(version.id);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-security-policy')).toBe(`frame-ancestors ${new URL(ctx.config.appUrl).origin}`);
    expect(res.headers.get('content-disposition')).toMatch(/^inline; filename="report.pdf"/);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await res.text()).toBe('%PDF-1.4 test');
  });

  it('a PDF inside an HTML site keeps the sandbox (the exception is only for file artifacts)', async () => {
    const site = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', title: 'site', kind: 'html', files: [
      { path: 'index.html', content: '<a href="r.pdf">r</a>', encoding: 'utf8' }, { path: 'r.pdf', ...b64('%PDF-1.4') },
    ] });
    expect((await serve(site.version.id, 'r.pdf')).headers.get('content-security-policy')).toMatch(/^sandbox /);
  });

  it('unknown types are an attachment, never rendered; text types show as text/plain', async () => {
    const zip = await publish('bundle.zip', [0x50, 0x4b, 3, 4]);
    const res = await serve(zip.version.id);
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="bundle.zip"/);
    expect(res.headers.get('content-security-policy')).toMatch(/^sandbox /);
    const csv = await publish('data.csv', 'a,b\n1,2\n');
    const t = await serve(csv.version.id);
    expect(t.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(await t.text()).toBe('a,b\n1,2\n');
  });

  it('the viewer gets the file and how to show it; no Pages menu', async () => {
    const { artifact } = await publish('clip.mp4', [0, 0, 0, 0x18]);
    const v = await loadViewer(ctx, { userId: 'm' }, { artifactId: artifact.id });
    expect(v.file).toEqual({ name: 'clip.mp4', contentType: 'video/mp4', size: 4, view: 'media' });
    expect(v.pages).toEqual([]);
  });

  it('search indexes text files, not binaries', async () => {
    const txt = await publish('notes.txt', 'quarterly beacon numbers');
    const bin = await publish('blob.bin', 'quarterly beacon numbers');
    const rows = await ctx.db.selectFrom('artifact_search').select(['artifact_id', 'body_text']).execute();
    expect(rows.find((r) => r.artifact_id === txt.artifact.id)?.body_text).toContain('beacon');
    expect(rows.find((r) => r.artifact_id === bin.artifact.id)?.body_text ?? '').toBe('');
  });

  it('odd names (no dot, dotfile, prototype words) are plain downloads', async () => {
    const { contentTypeFor } = await import('@/domain/paths');
    expect(['Makefile', '.htaccess', 'x.constructor', 'y.__proto__'].map(contentTypeFor)).toEqual(Array(4).fill('application/octet-stream'));
    const { version } = await publish('x.constructor', 'data');
    expect((await serve(version.id)).headers.get('content-disposition')).toMatch(/^attachment/);
  });

  it('an HTML file in a subfolder opens at its real path (relative links resolve)', async () => {
    const { artifact } = await publish('docs/a.html', '<a href="b.html">b</a>');
    expect((await loadViewer(ctx, { userId: 'm' }, { artifactId: artifact.id })).frameSrc).toMatch(/\/t\/[^/]+\/docs\/a\.html$/);
    const { artifact: img } = await publish('shots/x.png', PNG);
    expect((await loadViewer(ctx, { userId: 'm' }, { artifactId: img.id })).frameSrc).toMatch(/\/t\/[^/]+\/$/); // media page at the root
  });

  it('a site updated with a single binary file fails cleanly', async () => {
    const site = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', title: 's', kind: 'html', files: [{ path: 'index.html', content: 'x', encoding: 'utf8' }] });
    await expect(updateArtifact(ctx, { userId: 'm' }, { artifactId: site.artifact.id, files: [{ path: 'shot.png', ...b64(PNG) }] })).rejects.toThrow(/needs an index.html/);
  });
});
