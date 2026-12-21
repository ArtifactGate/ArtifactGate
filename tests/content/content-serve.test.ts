import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { publishArtifact } from '@/domain/artifacts';
import { mintContentToken } from '@/content/token';
import { contentPathFromRoute, serveContentFile } from '@/content/serve';
import { mermaidAsset } from '@/content/vendor';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
let html: { artifactId: string; versionId: string };
let mdVersion: string;

beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  for (const u of ['m', 'v', 'stranger']) await s.user(u);
  await s.entity('e1', 'm');
  await s.member('e1', 'm');
  await s.project('p1', 'e1', 'm');
  await s.share('project', 'p1', 'm', 'editor');
  await s.share('project', 'p1', 'v', 'viewer');
  const a = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'Page', kind: 'html', files: [
    { path: 'index.html', content: '<h1>hi</h1>', encoding: 'utf8' },
    { path: 'assets/app.css', content: 'h1{color:red}', encoding: 'utf8' },
  ] });
  html = { artifactId: a.artifact.id, versionId: a.version.id };
  const md = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'Notes <x>', kind: 'markdown', files: [{ path: 'index.md', content: '# Hello', encoding: 'utf8' }] });
  mdVersion = md.version.id;
});
afterEach(async () => cleanup());

const tok = (versionId: string, userId = 'v') => mintContentToken(ctx.config.appSecret, { versionId, userId });
const serve = (path: string, versionId = html.versionId, token = tok(versionId)) => serveContentFile(ctx, { versionId, token, path });

describe('serveContentFile', () => {
  it('valid token serves bytes with isolation headers and no cookies', async () => {
    const res = await serve('assets/app.css');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('h1{color:red}');
    expect(res.headers.get('content-type')).toBe('text/css; charset=utf-8');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('cache-control')).toBe('private, max-age=300');
    expect(res.headers.get('content-security-policy')).toBe("sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals; frame-ancestors http://localhost:3000; base-uri 'none'; form-action 'none'");
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('root path serves index.html with the selection bridge appended', async () => {
    const body = await (await serve('')).text();
    expect(body.startsWith('<h1>hi</h1><script>')).toBe(true);
    expect(body).toContain('"index.html"');
    expect(body).toContain('"http://localhost:3000"');
  });

  it('non-HTML files are served untouched', async () => {
    expect(await (await serve('assets/app.css')).text()).toBe('h1{color:red}');
  });

  it('serves a path in any case or Unicode form', async () => {
    expect(await (await serve('Assets/App.CSS')).text()).toBe('h1{color:red}');
    expect((await serve('assets/nope.css')).status).toBe(404);
  });

  it('a version stored before folding (mixed case) is served by its exact path and by any spelling', async () => {
    const old = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'Old', kind: 'html', files: [
      { path: 'index.html', content: '<h1>old</h1>', encoding: 'utf8' }, { path: 'a.css', content: 'x', encoding: 'utf8' },
    ] });
    await ctx.db.updateTable('version_files').set({ path: 'Assets/App.css' }).where('version_id', '=', old.version.id).where('path', '=', 'a.css').execute();
    expect(await (await serve('Assets/App.css', old.version.id)).text()).toBe('x');
    expect(await (await serve('assets/app.css', old.version.id)).text()).toBe('x');
  });

  it('non-HTML files allow any origin (sandboxed pages fetch them from origin "null"); HTML pages do not', async () => {
    expect((await serve('assets/app.css')).headers.get('access-control-allow-origin')).toBe('*');
    expect((await serve('')).headers.get('access-control-allow-origin')).toBeNull();
    expect((await serve('', mdVersion, tok(mdVersion))).headers.get('access-control-allow-origin')).toBeNull();
  });

  it('markdown with a mermaid block loads mermaid from the app host', async () => {
    const md = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'Flow', kind: 'markdown', files: [{ path: 'index.md', content: '```mermaid\ngraph TD; A-->B\n```', encoding: 'utf8' }] });
    const body = await (await serve('index.md', md.version.id)).text();
    const { hash } = await mermaidAsset();
    expect(body).toContain(`<script src="http://localhost:3000/vendor/mermaid.js?v=${hash}"></script>`);
    expect(body).toContain('<pre class="mermaid">');
  });

  it('a folder URL keeps its trailing slash, so about/ serves about/index.html', async () => {
    const site = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'Site', kind: 'html', files: [
      { path: 'index.html', content: '<a href="about/">about</a>', encoding: 'utf8' },
      { path: 'about/index.html', content: '<h1>About</h1>', encoding: 'utf8' },
    ] });
    const vid = site.version.id;
    expect(contentPathFromRoute(['about'], `http://x/content/${vid}/t/about/`)).toBe('about/');
    expect(contentPathFromRoute(['about'], `http://x/content/${vid}/t/about`)).toBe('about');
    expect(contentPathFromRoute(undefined, `http://x/content/${vid}/t/`)).toBe('');
    expect(contentPathFromRoute(['about/index.html'], `http://x/content/${vid}/t/about%2Findex.html`)).toBe('about%2Findex.html'); // %2F is not a separator
    const res = await serve(contentPathFromRoute(['about'], 'http://x/c/v/t/about/'), vid);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<h1>About</h1>');
    expect((await serve('about', vid)).status).toBe(404);
  });

  it('tells the bridge which files the version has', async () => {
    const body = await (await serve('index.html')).text();
    expect(body).toContain('["assets/app.css","index.html"]');
  });

  it('markdown entry is rendered to HTML with escaped title', async () => {
    const res = await serve('', mdVersion);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const body = await res.text();
    expect(body).toContain('<h1>Hello</h1>');
    expect(body).toContain('<title>Notes &lt;x&gt;</title>');
    expect(body).toContain('"index.md"'); // bridge reports the markdown file as the anchor file
  });

  it('token for other version → 404', async () => {
    expect((await serve('index.html', html.versionId, tok(mdVersion))).status).toBe(404);
  });

  it('garbage token → 404', async () => {
    expect((await serve('index.html', html.versionId, 'nope')).status).toBe(404);
  });

  it('user lost access → 404', async () => {
    const t = tok(html.versionId);
    await ctx.db.deleteFrom('share_members').where('user_id', '=', 'v').execute();
    expect((await serve('index.html', html.versionId, t)).status).toBe(404);
  });

  it('stranger token → 404', async () => {
    expect((await serve('index.html', html.versionId, tok(html.versionId, 'stranger'))).status).toBe(404);
  });

  it('deleted artifact → 404', async () => {
    await ctx.db.updateTable('artifacts').set({ deleted_at: new Date().toISOString() }).where('id', '=', html.artifactId).execute();
    expect((await serve('index.html')).status).toBe(404);
  });

  it.each(['../index.html', 'assets/../index.html', '%2e%2e/index.html', '/etc/passwd', 'assets//app.css', 'missing.css'])('bad path %s → 404', async (p) => {
    const res = await serve(p);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe('Not found');
  });
});

describe('watermark inside the page', () => {
  it('only when the entity watermarks: HTML and Markdown pages carry the viewer\'s own self-repairing layer; other files never', async () => {
    expect(await (await serve('')).text()).not.toContain('aria-hidden');
    await ctx.db.updateTable('entities').set({ watermark: 1 }).where('id', '=', 'e1').execute();
    await ctx.db.updateTable('users').set({ name: 'Vera' }).where('id', '=', 'v').execute();
    const page = await (await serve('')).text();
    expect(page).toContain('new MutationObserver(fix)');
    // Name, email and when it was served, one row each in the tile.
    expect(page).toContain(encodeURIComponent('>Vera</tspan>'));
    expect(page).toContain(encodeURIComponent('>v@x.com</tspan>'));
    expect(page).toMatch(/%3E\d{4}-\d{2}-\d{2}%20\d{2}%3A\d{2}%20UTC%3C%2Ftspan%3E/);
    expect(page).toMatch(/position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important/);
    expect(await (await serve('', mdVersion)).text()).toContain('new MutationObserver(fix)');
    expect(await (await serve('assets/app.css')).text()).toBe('h1{color:red}');
    // Another viewer's page names them, not Vera.
    expect(await (await serve('', html.versionId, tok(html.versionId, 'm'))).text()).toContain(encodeURIComponent('m@x.com'));
  });
});
