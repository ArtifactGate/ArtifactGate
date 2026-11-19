import { describe, expect, it } from 'vitest';
import { annotatorScript, injectAnnotator } from '@/content/annotate';
import { parseSelectionMessage } from '@/web/selection';

const opts = { appOrigin: 'http://localhost:3000', file: 'docs/index.html', files: ['docs/index.html'] };

describe('injectAnnotator', () => {
  it('always appends at the very end (never inside the document, e.g. a "</body>" in a script string)', () => {
    const doc = '<html><body><script>f.srcdoc = "<html><body></body></html>"; done()</script>';
    const out = new TextDecoder().decode(injectAnnotator(new TextEncoder().encode(doc), opts));
    expect(out.startsWith(doc)).toBe(true);
    expect(out.slice(doc.length)).toMatch(/^<script>[\s\S]+<\/script>$/);
  });
  it('keeps the original bytes untouched (no decode/re-encode)', () => {
    const latin1 = new Uint8Array([0x3c, 0x70, 0x3e, 0xe9, 0x3c, 0x2f, 0x70, 0x3e]); // <p>é</p> in Latin-1
    const out = injectAnnotator(latin1, opts);
    expect(Array.from(out.slice(0, latin1.length))).toEqual(Array.from(latin1));
  });
  it('embeds app origin and file as JSON, safely escaped', () => {
    const s = annotatorScript({ appOrigin: 'http://localhost:3000', file: 'a</script><b>.html', files: [] });
    expect(s).toContain('"http://localhost:3000"');
    expect(s).not.toContain('</script><b>');
    expect(s).toContain('\\u003c/script>');
  });
});

describe('link hand-off', () => {
  it('embeds the version file list, escaped, and hands off other relative links as ag:open', () => {
    const s = annotatorScript({ appOrigin: 'http://localhost:3000', file: 'index.md', files: ['index.md', 'x</script>.md'] });
    expect(s).toContain('["index.md","x\\u003c/script>.md"]');
    expect(s).toContain("type:'ag:open'");
  });
});

describe('parseSelectionMessage', () => {
  it('accepts a well-formed selection', () => {
    expect(parseSelectionMessage({ type: 'ag:selection', file: 'index.html', quote: 'brown fox', prefix: 'quick ', suffix: ' jumps' }))
      .toEqual({ file: 'index.html', quote: 'brown fox', prefix: 'quick ', suffix: ' jumps' });
  });
  it('empty quote means selection cleared', () => {
    expect(parseSelectionMessage({ type: 'ag:selection', file: 'index.html', quote: '' })).toBeNull();
  });
  it.each([
    [null], ['string'], [{ type: 'other', file: 'a', quote: 'b' }], [{ type: 'ag:selection', file: 1, quote: 'b' }],
    [{ type: 'ag:selection', file: 'a', quote: { toString: (): string => 'x' } }], [{ type: 'ag:selection', file: '', quote: 'b' }],
  ])('rejects %j', (m) => {
    expect(parseSelectionMessage(m)).toBeNull();
  });
  it('clamps oversize quote and context', () => {
    const r = parseSelectionMessage({ type: 'ag:selection', file: 'a.html', quote: 'q'.repeat(900), prefix: 'p'.repeat(200), suffix: 's'.repeat(200) })!;
    expect(r.quote).toHaveLength(500);
    expect(r.prefix).toHaveLength(64);
    expect(r.suffix).toHaveLength(64);
  });
  it('trims whitespace-only quotes to null', () => {
    expect(parseSelectionMessage({ type: 'ag:selection', file: 'a.html', quote: '   \n ' })).toBeNull();
  });
});

describe('parseScrollMessage', () => {
  it('accepts a finite, non-negative y only', async () => {
    const { parseScrollMessage } = await import('@/web/selection');
    expect(parseScrollMessage({ type: 'ag:scroll', y: 120 })).toBe(120);
    expect(parseScrollMessage({ type: 'ag:scroll', y: 0 })).toBe(0);
    for (const bad of [null, 'x', { type: 'ag:scroll' }, { type: 'ag:scroll', y: '5' }, { type: 'ag:scroll', y: -1 }, { type: 'ag:scroll', y: Infinity }, { type: 'ag:selection', y: 5 }]) {
      expect(parseScrollMessage(bad)).toBeNull();
    }
  });
});

describe('bridge print/scroll', () => {
  it('prints only on a request from the parent window, and reports scroll to the app origin', async () => {
    const { annotatorScript } = await import('@/content/annotate');
    const js = annotatorScript({ appOrigin: 'https://app.example', file: 'index.html', files: ['index.html'] });
    expect(js).toContain("if(e.source===parent&&e.data&&e.data.type==='ag:print'){window.print();return}");
    expect(js).toContain("parent.postMessage({type:'ag:scroll',y:Math.round(window.scrollY)},O)");
  });
});
