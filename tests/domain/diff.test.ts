import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { publishArtifact, updateArtifact, type FileInput } from '@/domain/artifacts';
import { NotFound } from '@/domain/errors';
import { diffVersions } from '@/domain/diff';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
let artifactId: string;
const u = (path: string, content: string): FileInput => ({ path, content, encoding: 'utf8' });
const PNG1 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]).toString('base64');
const PNG2 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 2]).toString('base64');
const lines = (n: number, change?: number) => Array.from({ length: n }, (_, i) => (i === change ? `changed ${i}` : `line ${i}`)).join('\n') + '\n';

beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  for (const x of ['m', 'stranger']) await s.user(x);
  await s.entity('e1', 'm');
  await s.member('e1', 'm');
  await s.project('p1', 'e1', 'm');
  await s.share('project', 'p1', 'm', 'editor');
  ({ artifact: { id: artifactId } } = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'D', kind: 'html', files: [
    u('index.html', lines(20)), u('same.css', 'a{}'), u('gone.js', 'x'),
    { path: 'logo.png', content: PNG1, encoding: 'base64' },
  ] }));
  await updateArtifact(ctx, { userId: 'm' }, { artifactId, files: [
    u('index.html', lines(20, 10)), u('same.css', 'a{}'), u('new.md', '# n'),
    { path: 'logo.png', content: PNG2, encoding: 'base64' },
  ] });
});
afterEach(async () => cleanup());

const byPath = async (from = 1, to = 2) => Object.fromEntries((await diffVersions(ctx, { userId: 'm' }, { artifactId, from, to })).files.map((f) => [f.path, f]));

describe('diffVersions', () => {
  it('added/removed/changed/same classification', async () => {
    const f = await byPath();
    expect(f['index.html'].status).toBe('changed');
    expect(f['same.css'].status).toBe('same');
    expect(f['gone.js'].status).toBe('removed');
    expect(f['new.md'].status).toBe('added');
    expect(f['logo.png'].status).toBe('changed');
  });

  it('identical sha skips diff', async () => {
    expect((await byPath())['same.css'].hunks).toBeUndefined();
  });

  it('line hunks for small change with 3-line context', async () => {
    const h = (await byPath())['index.html'].hunks!;
    const linesOf = (t: 'add' | 'del' | 'ctx') => h.flatMap((x) => (x.type === t ? x.lines : []));
    expect(linesOf('del')).toEqual(['line 10']);
    expect(linesOf('add')).toEqual(['changed 10']);
    const ctxLines = linesOf('ctx');
    expect(ctxLines).toEqual(['line 7', 'line 8', 'line 9', 'line 11', 'line 12', 'line 13']);
    expect(h.some((x) => x.type === 'skip')).toBe(true);
  });

  it('added text file shows all lines as add', async () => {
    expect((await byPath())['new.md'].hunks).toEqual([{ type: 'add', lines: ['# n'] }]);
  });

  it('>1 MB → too_large', async () => {
    const big = 'x'.repeat(1_048_577);
    await updateArtifact(ctx, { userId: 'm' }, { artifactId, files: [u('index.html', big)] });
    const f = await byPath(2, 3);
    expect(f['index.html']).toMatchObject({ status: 'changed', kind: 'too_large' });
    expect(f['index.html'].hunks).toBeUndefined();
  });

  it('image → both srcs on the content host', async () => {
    const img = (await byPath())['logo.png'];
    expect(img.kind).toBe('image');
    expect(img.fromSrc).toMatch(/^http:\/\/v-[0-9a-f-]+\.content\.localhost:3000\/t\/[A-Za-z0-9_-]+\/logo\.png$/);
    expect(img.toSrc).toMatch(/\/logo\.png$/);
    expect(img.fromSrc).not.toBe(img.toSrc);
  });

  it('from/to unknown → NotFound; stranger → NotFound', async () => {
    await expect(diffVersions(ctx, { userId: 'm' }, { artifactId, from: 1, to: 9 })).rejects.toBeInstanceOf(NotFound);
    await expect(diffVersions(ctx, { userId: 'stranger' }, { artifactId, from: 1, to: 2 })).rejects.toBeInstanceOf(NotFound);
  });

  it('wholesale rewrite of a large file → too_different, and returns quickly', async () => {
    const a = Array.from({ length: 20000 }, (_, i) => `alpha ${i} ${'a'.repeat(10)}`).join('\n');
    const b = Array.from({ length: 20000 }, (_, i) => `omega ${i} ${'b'.repeat(10)}`).join('\n');
    await updateArtifact(ctx, { userId: 'm' }, { artifactId, files: [u('index.html', a)] });
    await updateArtifact(ctx, { userId: 'm' }, { artifactId, files: [u('index.html', b)] });
    const t = Date.now();
    const f = await byPath(3, 4);
    expect(Date.now() - t).toBeLessThan(10_000); // guards the 54 s unbounded-diff regression; 3 s flaked under full-suite load
    expect(f['index.html']).toMatchObject({ status: 'changed', kind: 'too_different' });
    expect(f['index.html'].hunks).toBeUndefined();
  });

  it('same content at a new path is renamed', async () => {
    await updateArtifact(ctx, { userId: 'm' }, { artifactId, files: [u('index.html', 'x'), u('old.css', 'a{color:blue}')] });
    await updateArtifact(ctx, { userId: 'm' }, { artifactId, files: [u('index.html', 'x'), u('new.css', 'a{color:blue}')] });
    const { files } = await diffVersions(ctx, { userId: 'm' }, { artifactId, from: 3, to: 4 });
    expect(files.filter((f) => f.path !== 'index.html')).toEqual([expect.objectContaining({ path: 'new.css', fromPath: 'old.css', status: 'renamed' })]);
  });

  it('identical-content files pair one-to-one in path order', async () => {
    await updateArtifact(ctx, { userId: 'm' }, { artifactId, files: [u('index.html', 'x'), u('a.txt', 'same'), u('b.txt', 'same')] });
    await updateArtifact(ctx, { userId: 'm' }, { artifactId, files: [u('index.html', 'x'), u('c.txt', 'same')] });
    const f = await byPath(3, 4);
    expect(f['c.txt']).toMatchObject({ status: 'renamed', fromPath: 'a.txt' });
    expect(f['b.txt'].status).toBe('removed');
    expect(f['a.txt']).toBeUndefined();
  });

  it('binary changed carries sizes and short hashes', async () => {
    const img = (await byPath())['logo.png'];
    expect(img).toMatchObject({ fromSize: 5, toSize: 5 });
    expect(img.fromSha).toMatch(/^[0-9a-f]{12}$/);
    expect(img.toSha).toMatch(/^[0-9a-f]{12}$/);
    expect(img.fromSha).not.toBe(img.toSha);
  });
});

