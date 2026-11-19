import { describe, expect, it } from 'vitest';
import { listPages, pageLabel, pageUrl, parsePageMessage } from '@/web/pages';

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
