import { describe, expect, it } from 'vitest';
import { renderMarkdownPage } from '@/content/markdown';

describe('renderMarkdownPage', () => {
  it('renders headings/lists/tables/code in a full document', () => {
    const html = renderMarkdownPage('# Plan\n\n- a\n- b\n\n| x | y |\n|---|---|\n| 1 | 2 |\n\n```ts\nconst a = 1;\n```\n', 'Plan');
    expect(html).toMatch(/^<!doctype html>/i);
    expect(html).toContain('<h1>Plan</h1>');
    expect(html).toContain('<li>a</li>');
    expect(html).toContain('<table>');
    expect(html).toContain('<code class="language-ts">const a = 1;');
  });

  it('<script> in source appears escaped', () => {
    const html = renderMarkdownPage('hi <script>alert(1)</script>', 'T');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('javascript: link not rendered as href', () => {
    const html = renderMarkdownPage('[x](javascript:alert(1)) [y](JaVaScRiPt:alert(2)) [ok](https://example.com)', 'T');
    expect(html).not.toMatch(/href="javascript:/i);
    expect(html).toContain('href="https://example.com"');
  });

  it('raw <img onerror> escaped', () => {
    const html = renderMarkdownPage('<img src=x onerror=alert(1)>', 'T');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img');
  });

  it('title with </title><script> escaped', () => {
    const html = renderMarkdownPage('x', '</title><script>alert(1)</script>');
    expect(html).toContain('<title>&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;</title>');
  });
});
