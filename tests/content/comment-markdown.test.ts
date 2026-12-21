import { describe, expect, it } from 'vitest';
import { renderCommentMarkdown } from '@/content/comment-markdown';

describe('renderCommentMarkdown', () => {
  it('renders basic markdown', () => {
    expect(renderCommentMarkdown('**bold** and `code`')).toBe('<p><strong>bold</strong> and <code>code</code></p>\n');
  });
  it.each([
    ['<script>alert(1)</script>', '<script'],
    ['<img src=x onerror=alert(1)>', '<img'],
    ['[x](javascript:alert(1))', 'href="javascript'],
    ['[x](JaVaScRiPt:alert(1))', 'href="javascript'],
    ['[x](data:text/html;base64,PHNjcmlwdD4=)', 'href="data:'],
    ['![x](javascript:alert(1))', 'src="javascript'],
  ])('neutralizes %s', (src, forbidden) => {
    expect(renderCommentMarkdown(src).toLowerCase()).not.toContain(forbidden.toLowerCase());
  });
  it('links open safely in a new tab', () => {
    const html = renderCommentMarkdown('[docs](https://example.com) and https://example.org');
    expect(html).toContain('<a href="https://example.com" rel="noopener noreferrer nofollow" target="_blank">docs</a>');
    expect(html).toContain('href="https://example.org"');
  });
});
