import { describe, expect, it } from 'vitest';
import { groupPages, listPages, pageLabel, pageTitle, pageUrl, parsePageMessage, tokenExpiry } from '@/web/viewer/pages';
import { contentUrl, mintContentToken } from '@/content/token';

describe('pages', () => {
  it('lists only document files, entry first, rest by path', () => {
    expect(listPages(['b.md', 'css/x.css', 'index.md', 'a/c.html', 'img.png', 'd.markdown', 'e.htm'], 'index.md'))
      .toEqual(['index.md', 'a/c.html', 'b.md', 'd.markdown', 'e.htm']);
    expect(listPages(['index.html', 'app.js'], 'index.html')).toEqual(['index.html']);
  });

  it('labels: entry is Start, others drop the extension', () => {
    expect(pageLabel('index.md', 'index.md')).toBe('Start');
    expect(pageLabel('notes/q4.md', 'index.md')).toBe('notes/q4');
    expect(pageLabel('about.html', 'index.html')).toBe('about');
  });

  it('builds the frame URL with each segment encoded', () => {
    expect(pageUrl('https://v-1.c/t/tok/', 'notes/Q4 plan.md')).toBe('https://v-1.c/t/tok/notes/Q4%20plan.md');
  });

  it('accepts ag:page only for a listed file', () => {
    const pages = ['index.md', 'b.md'];
    expect(parsePageMessage({ type: 'ag:page', file: 'b.md' }, pages)).toBe('b.md');
    expect(parsePageMessage({ type: 'ag:page', file: 'evil.md' }, pages)).toBeNull();
    expect(parsePageMessage({ type: 'ag:page', file: 1 }, pages)).toBeNull();
    expect(parsePageMessage({ type: 'ag:open', file: 'b.md' }, pages)).toBeNull();
    expect(parsePageMessage(null, pages)).toBeNull();
  });
});

describe('tokenExpiry', () => {
  it('reads the expiry (unix seconds) from a frame URL; 0 when unreadable', () => {
    const cfg = { appUrl: 'http://localhost:3000', contentDomain: 'content.localhost' };
    const token = mintContentToken('s'.repeat(32), { versionId: 'v1', userId: 'u', ttlSeconds: 60, now: 1_000_000_000_000 });
    expect(tokenExpiry(contentUrl(cfg, { versionId: 'v1', token, path: '' }))).toBe(1_000_000_060);
    expect(tokenExpiry('http://x/t/!!/')).toBe(0);
    expect(tokenExpiry('nonsense')).toBe(0);
  });

  it('groups pages under folder headings, root pages first', () => {
    const page = (path: string, label: string, nested = false) => ({ kind: 'page', path, label, nested });
    const folder = (f: string) => ({ kind: 'folder', folder: f });
    expect(groupPages(['index.md', 'a/c.html', 'b.md', 'guide/setup.md', 'guide/deploy.md', 'x/y/z.md'], 'index.md')).toEqual([
      page('index.md', 'Start'), page('b.md', 'b'),
      folder('a'), page('a/c.html', 'c', true),
      folder('guide'), page('guide/deploy.md', 'deploy', true), page('guide/setup.md', 'setup', true),
      folder('x/y'), page('x/y/z.md', 'z', true),
    ]);
    expect(groupPages(['index.html', 'about.html'], 'index.html')).toEqual([page('index.html', 'Start'), page('about.html', 'about')]);
    const folders = groupPages(['index.md', 'guide-old/a.md', 'guide/sub/b.md', 'guide/c.md'], 'index.md').filter((r) => r.kind === 'folder');
    expect(folders.map((r) => (r as { folder: string }).folder)).toEqual(['guide', 'guide/sub', 'guide-old']);
  });
});

describe('page titles (Pages menu labels)', () => {
  it('Markdown: first # or ## heading, inline markup and front matter stripped, code fences ignored', () => {
    expect(pageTitle('a.md', '---\ntitle: x\n---\n```\n# not this\n```\nText\n## Install **fast** with [ag](cli.md) ##\n# Later')).toBe('Install fast with ag');
    expect(pageTitle('a.md', 'no heading here\n### too deep')).toBeNull();
  });
  it('HTML: first <h1> as text (tags stripped, entities decoded), else <title>, capped at 80 chars', () => {
    expect(pageTitle('a.html', '<title>T</title><h1 class="x">Q&amp;A <em>today</em>&#33;</h1>')).toBe('Q&A today!');
    expect(pageTitle('a.htm', '<title> Just  the title </title><p>x</p>')).toBe('Just the title');
    expect(pageTitle('a.html', `<h1>${'x'.repeat(200)}</h1>`)).toHaveLength(80);
    expect(pageTitle('a.html', '<p>none</p>')).toBeNull();
  });
  it('labels prefer the title, then the file name (Start for the entry)', () => {
    const titles = { 'guide/install.md': 'Installing' };
    expect(pageLabel('guide/install.md', 'index.md', titles)).toBe('Installing');
    expect(pageLabel('index.md', 'index.md', titles)).toBe('Start');
    expect(groupPages(['index.md', 'guide/install.md'], 'index.md', titles)).toEqual([
      { kind: 'page', path: 'index.md', label: 'Start', nested: false },
      { kind: 'folder', folder: 'guide' },
      { kind: 'page', path: 'guide/install.md', label: 'Installing', nested: true },
    ]);
  });
});

describe('page titles: hostile input', () => {
  it('out-of-range entities stay text (no crash); invisible and bidi characters are dropped; no half surrogates', () => {
    expect(pageTitle('a.md', '# &#99999999; &#x110000; &#0; ok')).toBe('&#99999999; &#x110000; &#0; ok');
    expect(pageTitle('a.md', '# Ab\u202Ecd\u200B\u0007')).toBe('Abcd');
    expect(pageTitle('a.md', `# ${'x'.repeat(79)}😀😀`)).toBe(`${'x'.repeat(79)}😀`);
  });
  it('stays fast on 64 KB worst cases (no regex backtracking)', () => {
    const K = 64 * 1024;
    const inputs: [string, string][] = [
      ['a.md', `# a${' '.repeat(K)}b`], ['a.md', `# a${'#'.repeat(K)}b`], ['a.md', `# ${'['.repeat(K)}`], ['a.md', `# ${'[x]('.repeat(K / 4)}`],
      ['a.html', `<h1>${'<'.repeat(K)}</h1>`], ['a.html', '<h1>'.repeat(K / 4)], ['a.html', `<title>${'&'.repeat(K)}`], ['a.md', '```\n'.repeat(K / 4)],
    ];
    const t0 = performance.now();
    for (const [p, text] of inputs) pageTitle(p, text);
    expect(performance.now() - t0).toBeLessThan(500);
  });
});
