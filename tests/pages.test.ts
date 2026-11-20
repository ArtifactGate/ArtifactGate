import { describe, expect, it } from 'vitest';
import { groupPages, listPages, pageLabel, pageUrl, parsePageMessage, tokenExpiry } from '@/web/pages';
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
