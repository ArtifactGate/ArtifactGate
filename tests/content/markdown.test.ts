import { describe, expect, it } from 'vitest';
import { renderMarkdownBody, renderMarkdownPage } from '@/content/markdown';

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

  describe('mermaid', () => {
    const src = 'https://app.example/vendor/mermaid.js?v=abc';
    const doc = '# D\n\n```mermaid\ngraph TD\n  A[Start] --> B</pre><script>alert(1)</script>\n```\n';

    it('renders a mermaid fence as an escaped <pre class="mermaid"> and loads the script once', () => {
      const html = renderMarkdownPage(doc + doc, 'T', { mermaidSrc: src });
      expect(html).toContain('<pre class="mermaid">graph TD\n  A[Start] --&gt; B&lt;/pre&gt;&lt;script&gt;alert(1)&lt;/script&gt;\n</pre>');
      expect(html).not.toContain('<script>alert(1)');
      expect(html.split(`<script src="${src}"></script>`)).toHaveLength(2);
      expect(html).toContain("securityLevel:'strict'");
    });

    it('adds no script when there is no mermaid block, or no script URL', () => {
      expect(renderMarkdownPage('```ts\nx\n```', 'T', { mermaidSrc: src })).not.toContain('<script');
      expect(renderMarkdownPage(doc, 'T')).not.toContain('<script');
    });

    it('keeps the diagram source as text for search and comment anchors', () => {
      expect(renderMarkdownBody(doc)).toContain('A[Start]');
    });
  });
});

describe('links', () => {
  it('opens absolute links in a new tab, leaves relative links alone', () => {
    const html = renderMarkdownPage('[a](https://x.example/y) [b](cli.md) [c](#top)', 'T');
    expect(html).toContain('<a href="https://x.example/y" target="_blank" rel="noopener noreferrer">a</a>');
    expect(html).toContain('<a href="cli.md">b</a>');
    expect(html).toContain('<a href="#top">c</a>');
  });
});
