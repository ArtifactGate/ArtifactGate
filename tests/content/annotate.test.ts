import { describe, expect, it } from 'vitest';
import { annotatorScript, injectAnnotator } from '@/content/annotate';
import { parseRegionMessage, parseSelectionMessage } from '@/web/viewer/selection';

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
    expect(s).toContain("type:'ag:page',file:F");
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
    const { parseScrollMessage } = await import('@/web/viewer/selection');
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

describe('bridge click hand-off (behaviour)', () => {
  // Runs the real script against a minimal fake DOM and fires its click listener.
  function click(files: string[], page: string, href: string, opts: { meta?: boolean; target?: string; download?: boolean } = {}) {
    const listeners: Record<string, (e: unknown) => void> = {};
    const posted: unknown[] = [];
    const location = new URL(page);
    const document = {
      addEventListener: (t: string, f: (e: unknown) => void) => { listeners[t] = f; },
      createElement: () => ({}), head: { appendChild: () => {} }, documentElement: {},
    };
    const window = { addEventListener: () => {} };
    const parent = { postMessage: (m: unknown) => posted.push(m) };
    new Function('window', 'document', 'parent', 'location', annotatorScript({ appOrigin: 'http://app', file: 'index.html', files }))(window, document, parent, location);
    loaded = posted.splice(0); // the page-load report; these tests are about clicks
    let prevented = false;
    const a = { href: new URL(href, location).href, target: opts.target ?? '', hasAttribute: (n: string) => n === 'download' && !!opts.download };
    listeners.click({ button: 0, metaKey: !!opts.meta, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false,
      target: { closest: () => a }, preventDefault: () => { prevented = true; } });
    return { prevented, posted };
  }
  let loaded: unknown[] = [];
  const page = 'http://v-1.content.localhost/t/TOK/index.html';

  it('reports the open page on load (for the Pages menu)', () => {
    click(['index.html'], page, '#x');
    expect(loaded).toEqual([{ type: 'ag:page', file: 'index.html' }]);
  });
  const files = ['index.html', 'about/index.html', 'a b.html', 'docs/guide.html'];

  it('hands a link to a non-file (sibling artifact) to the viewer', () => {
    expect(click(files, page, 'q4-plan.md')).toEqual({ prevented: true, posted: [{ type: 'ag:open', href: 'q4-plan.md' }] });
    expect(click(files, 'http://v-1.content.localhost/t/TOK/docs/guide.html', '../q4-plan')).toEqual({ prevented: true, posted: [{ type: 'ag:open', href: 'q4-plan' }] });
  });

  it('leaves the artifact\'s own files, folders, anchors, other sites and modified clicks alone', () => {
    // Own files in any case: stored paths are lower case, links may not be (Docs/Guide.HTML, About/).
    for (const href of ['index.html', 'docs/guide.html?x=1#y', 'Docs/Guide.HTML', 'About/', '#top', 'about/', 'about', 'a%20b.html', 'https://example.com/x', 'http://v-1.content.localhost/t/TOK/'])
      expect(click(files, page, href), href).toEqual({ prevented: false, posted: [] });
    expect(click(files, page, 'q4-plan.md', { meta: true }).prevented).toBe(false);
    expect(click(files, page, 'q4-plan.md', { target: '_blank' }).prevented).toBe(false);
  });

  it('leaves <a download> links to the browser', () => {
    expect(click(files, page, 'report.csv', { download: true })).toEqual({ prevented: false, posted: [] });
  });

  it('an encoded slash is part of a name, not a folder: no hand-off of a rewritten path', () => {
    expect(click(files, page, 'about%2Findex.html')).toEqual({ prevented: false, posted: [] });
    expect(click(files, page, 'q4%2Fplan')).toEqual({ prevented: false, posted: [] });
  });
});

describe('parseRegionMessage', () => {
  it('accepts finite numbers, clamps into the image, and turns tiny drags into points', () => {
    expect(parseRegionMessage({ type: 'ag:region', file: 'a.png', x: 0.2, y: 0.3, w: 0.9, h: 0.1 })).toEqual({ file: 'a.png', region: { x: 0.2, y: 0.3, w: 0.8, h: 0.1 } });
    expect(parseRegionMessage({ type: 'ag:region', file: 'a.png', x: -1, y: 2, w: 0.005, h: 0.002 })).toEqual({ file: 'a.png', region: { x: 0, y: 1, w: 0, h: 0 } });
    for (const m of [null, 'x', { type: 'ag:region', file: '', x: 0, y: 0, w: 0, h: 0 }, { type: 'ag:region', file: 'a.png', x: '1', y: 0, w: 0, h: 0 }, { type: 'ag:region', file: 'a.png', x: Infinity, y: 0, w: 0, h: 0 }, { type: 'ag:selection', file: 'a.png', x: 0, y: 0, w: 0, h: 0 }]) {
      expect(parseRegionMessage(m)).toBeNull();
    }
  });
});
