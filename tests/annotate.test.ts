import { describe, expect, it } from 'vitest';
import { annotatorScript, injectAnnotator } from '@/content/annotate';
import { parseSelectionMessage } from '@/web/selection';

const opts = { appOrigin: 'http://localhost:3000', file: 'docs/index.html' };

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
    const s = annotatorScript({ appOrigin: 'http://localhost:3000', file: 'a</script><b>.html' });
    expect(s).toContain('"http://localhost:3000"');
    expect(s).not.toContain('</script><b>');
    expect(s).toContain('\\u003c/script>');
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
