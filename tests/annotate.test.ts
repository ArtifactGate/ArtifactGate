import { describe, expect, it } from 'vitest';
import { annotatorScript, injectAnnotator } from '@/content/annotate';
import { parseSelectionMessage } from '@/web/selection';

const opts = { appOrigin: 'http://localhost:3000', file: 'docs/index.html' };

describe('injectAnnotator', () => {
  it('inserts the script before </body>', () => {
    const out = injectAnnotator('<html><body><p>x</p></body></html>', opts);
    expect(out).toMatch(/<p>x<\/p><script>[\s\S]+<\/script><\/body><\/html>$/);
  });
  it('appends when there is no </body>', () => {
    expect(injectAnnotator('<p>x</p>', opts)).toMatch(/^<p>x<\/p><script>[\s\S]+<\/script>$/);
  });
  it('uses the last </body> (case-insensitive)', () => {
    const out = injectAnnotator('<BODY><pre>&lt;/body&gt;</pre></BODY>', opts);
    expect(out.indexOf('<script>')).toBeGreaterThan(out.indexOf('</pre>'));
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
