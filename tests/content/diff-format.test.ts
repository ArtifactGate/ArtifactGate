import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { publishArtifact, updateArtifact, type FileInput } from '@/domain/artifacts';
import { diffVersions, type Hunk } from '@/domain/diff';
import { formatPair, MAX_FORMAT_BYTES } from '@/content/format';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
const u = (path: string, content: string): FileInput => ({ path, content, encoding: 'utf8' });
const changed = (h: Hunk[] = []) => h.flatMap((x) => (x.type === 'add' || x.type === 'del' ? x.lines.map((l) => `${x.type === 'add' ? '+' : '-'}${l.trim()}`) : []));

const MIN_V1 = '<!doctype html><html><head><style>h1{color:red}</style></head><body><main><h1>Q4 Plan</h1><ul><li>Ship login</li><li>Ship viewer</li></ul><button>Click</button></main></body></html>';
const MIN_V2 = MIN_V1.replace('<li>Ship viewer</li>', '<li>Ship viewer</li><li>Ship diff</li>');

beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  await s.user('m');
  await s.entity('e1', 'm');
  await s.member('e1', 'm', 'admin');
});
afterEach(async () => cleanup());

async function diff(v1: FileInput[], v2: FileInput[], format: boolean) {
  const { artifact } = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', title: 'F', kind: 'html', files: v1 });
  await updateArtifact(ctx, { userId: 'm' }, { artifactId: artifact.id, files: v2 });
  return Object.fromEntries((await diffVersions(ctx, { userId: 'm' }, { artifactId: artifact.id, from: 1, to: 2, format })).files.map((f) => [f.path, f]));
}

describe('formatted diffs', () => {
  it('a one-line minified page diffs down to the one added element', async () => {
    const raw = await diff([u('index.html', MIN_V1)], [u('index.html', MIN_V2)], false);
    expect(raw['index.html'].formatting).toBeUndefined();
    expect(changed(raw['index.html'].hunks)).toHaveLength(2); // the whole line, removed and re-added

    const f = await diff([u('index.html', MIN_V1)], [u('index.html', MIN_V2)], true);
    expect(f['index.html'].formatting).toBe('formatted');
    expect(changed(f['index.html'].hunks)).toEqual(['+<li>Ship diff</li>']);
  });

  it('formats CSS, JS and JSON; leaves Markdown as written', async () => {
    const f = await diff(
      [u('index.html', '<p>x</p>'), u('a.css', 'a{color:red;margin:0}'), u('a.js', 'const a=1;function f(){return a}'), u('d.json', '{"a":1,"b":[1,2]}'), u('n.md', '# T\n\none\n')],
      [u('index.html', '<p>x</p>'), u('a.css', 'a{color:blue;margin:0}'), u('a.js', 'const a=2;function f(){return a}'), u('d.json', '{"a":1,"b":[1,3]}'), u('n.md', '# T\n\ntwo\n')],
      true,
    );
    expect(changed(f['a.css'].hunks)).toEqual(['-color: red;', '+color: blue;']);
    expect(changed(f['a.js'].hunks)).toEqual(['-const a = 1;', '+const a = 2;']);
    expect(changed(f['d.json'].hunks)).toEqual(['-2', '+3']);
    expect(f['n.md'].formatting).toBeUndefined();
  });

  it('invalid JSON is compared as stored, on both sides', async () => {
    const f = await diff([u('index.html', '<p>x</p>'), u('d.json', '{"a":1}')], [u('index.html', '<p>x</p>'), u('d.json', '{"a":1,}')], true);
    expect(f['d.json'].formatting).toBe('unformattable');
    expect(changed(f['d.json'].hunks)).toEqual(['-{"a":1}', '+{"a":1,}']);
  });

  it('HTML that browsers forgive but strict parsers reject still formats', async () => {
    const bad = '<main><ul><li>a</li></ul><button onclick="this.textContent=\\"ok\\"">Go</button></main>';
    const f = await diff([u('index.html', bad)], [u('index.html', bad.replace('<li>a</li>', '<li>a</li><li>b</li>'))], true);
    expect(f['index.html'].formatting).toBe('formatted');
    expect(changed(f['index.html'].hunks)).toEqual(['+<li>b</li>']);
  });

  it('added files are formatted too; oversized files are not', async () => {
    expect(formatPair('a.css', '', 'a{b:c}')).toEqual(['', 'a {\n  b: c\n}\n']);
    expect(formatPair('a.css', 'x'.repeat(MAX_FORMAT_BYTES + 1), '')).toBeNull();
    expect(formatPair('notes.txt', 'a', 'b')).toBeNull();
  });
});
