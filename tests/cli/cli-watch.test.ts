import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Ctx } from '@/domain/ctx';
import { createApiToken } from '@/auth/tokens';
import { getArtifact, publishArtifact, readArtifactFile } from '@/domain/artifacts';
import { handleMcp } from '@/mcp/http';
import { handleUploadPut } from '@/mcp/upload-http';
import { main } from '../../cli/ag.mjs';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
let token: string;
let dir: string;
beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  await s.user('m');
  await s.entity('acme', 'm');
  await s.member('acme', 'm');
  ({ token } = await createApiToken(ctx, { userId: 'm' }, { name: 't', scope: 'write' }));
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ag-watch-'));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
  await cleanup();
});

const report = async () => (await publishArtifact(ctx, { userId: 'm' }, { entityId: 'acme', title: 'Daily', kind: 'html', files: [
  { path: 'index.html', content: '<h1>daily</h1>', encoding: 'utf8' },
  { path: 'data.json', content: '{"day":1}', encoding: 'utf8' },
  { path: 'old.css', content: 'x{}', encoding: 'utf8' },
] })).artifact.id;
const current = async (id: string) => {
  const a = await getArtifact(ctx, { userId: 'm' }, { artifactId: id });
  return { version: a.version.number, paths: a.files.map((f) => f.path) };
};
const read = async (id: string, p: string) => new TextDecoder().decode((await readArtifactFile(ctx, { userId: 'm' }, { artifactId: id, path: p })).bytes);
async function until(check: () => Promise<boolean>, ms = 8000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
}

// Quiet window of the watcher, and how long a "nothing more happens" check waits: wide enough that a loaded machine
// can't split a burst (saves 30 ms apart) or finish a scan after the check gave up.
const QUIET = 250;
const SETTLE = 3 * QUIET;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function watch(args: string[]) {
  const ac = new AbortController();
  const out: string[] = [];
  const err: string[] = [];
  const done = main(['watch', ...args, '--interval', '20', '--quiet', String(QUIET)], {
    fetch: (url: string, init: RequestInit) => {
      const m = /\/api\/uploads\/([^/]+)\/files\/([0-9a-f]{64})$/.exec(new URL(url).pathname);
      return m ? handleUploadPut(ctx, new Request(url, init), decodeURIComponent(m[1]), m[2]) : handleMcp(ctx, new Request(url, init));
    },
    env: { AG_URL: 'http://localhost:3000', AG_TOKEN: token }, stdout: (s: string) => out.push(s), stderr: (s: string) => err.push(s), readConfig: async () => ({}),
    signal: ac.signal,
  } as never);
  return { stop: async () => { ac.abort(); return done; }, out, err };
}

describe('ag watch', () => {
  it('a directory: starts in step, one version per burst of saves, local deletes are removed', async () => {
    const id = await report();
    await fs.writeFile(path.join(dir, 'index.html'), '<h1>daily</h1>'); // unchanged: never re-sent
    await fs.writeFile(path.join(dir, 'Data.JSON'), '{"day":2}'); // another spelling of data.json: the same file
    const w = watch([id, dir, '-m', 'auto']);
    // Start: data.json differs, old.css isn't in the folder.
    await until(async () => w.out.length > 0); // printed once the server answered (the version lands just before)
    expect(await current(id)).toEqual({ version: 2, paths: ['data.json', 'index.html'] });
    expect(await read(id, 'data.json')).toBe('{"day":2}');
    expect(JSON.parse(w.out[0])).toEqual({ version: 2, sent: ['Data.JSON'], removed: ['old.css'] });

    // Three saves in a row, then quiet: one version with the last content.
    for (const day of [3, 4, 5]) {
      await fs.writeFile(path.join(dir, 'Data.JSON'), `{"day":${day}}`);
      await sleep(30);
    }
    // The last content arrives in the next version: a split burst would have needed more than one.
    await until(async () => (await read(id, 'data.json')) === '{"day":5}');
    expect((await current(id)).version).toBe(3);

    // A new nested file, then a delete.
    await fs.mkdir(path.join(dir, 'notes'));
    await fs.writeFile(path.join(dir, 'notes', 'today.md'), '# today');
    await until(async () => (await current(id)).paths.includes('notes/today.md'));
    await fs.rm(path.join(dir, 'notes'), { recursive: true });
    await until(async () => !(await current(id)).paths.includes('notes/today.md'));
    const v = (await current(id)).version;
    // Touching a file without changing its bytes publishes nothing.
    await fs.writeFile(path.join(dir, 'index.html'), '<h1>daily</h1>');
    await sleep(SETTLE);
    expect((await current(id)).version).toBe(v);
    expect(await w.stop()).toBe(0);
    const versions = await ctx.db.selectFrom('versions').select('message').where('artifact_id', '=', id).where('number', '>', 1).execute();
    expect(versions.every((x) => x.message === 'auto')).toBe(true);
  });

  it('a single file: only that path, never removes the others', async () => {
    const id = await report();
    const file = path.join(dir, 'data.json');
    await fs.writeFile(file, '{"day":1}');
    const w = watch([id, file]);
    await sleep(SETTLE);
    expect((await current(id)).version).toBe(1); // already in step
    await fs.writeFile(file, '{"day":9}');
    await until(async () => (await current(id)).version === 2);
    expect(await current(id)).toEqual({ version: 2, paths: ['data.json', 'index.html', 'old.css'] });
    await fs.rm(file);
    await sleep(SETTLE);
    expect((await current(id)).version).toBe(2); // a deleted single file is not removed from the artifact
    expect(await w.stop()).toBe(0);
  });

  it('usage errors and a failed send that is retried', async () => {
    const id = await report();
    const err: string[] = [];
    const io = { env: { AG_URL: 'http://localhost:3000', AG_TOKEN: token }, stdout: () => {}, stderr: (s: string) => err.push(s), readConfig: async () => ({}) };
    expect(await main(['watch', id], io as never)).toBe(2);
    expect(await main(['watch', id, path.join(dir, 'missing')], io as never)).toBe(2);
    expect(err.join('')).toMatch(/no such file or directory/);

    // The server refuses once (rate limit-ish 503), then accepts: the change still lands.
    await fs.writeFile(path.join(dir, 'data.json'), '{"day":1}');
    let fail = 0;
    const ac = new AbortController();
    const out: string[] = [];
    const errs: string[] = [];
    const done = main(['watch', id, path.join(dir, 'data.json'), '--interval', '20', '--quiet', '40'], {
      fetch: async (url: string, init: RequestInit) => {
        const body = typeof init.body === 'string' ? init.body : '';
        if (fail > 0 && body.includes('update_artifact')) { fail--; return new Response('down', { status: 503 }); }
        return handleMcp(ctx, new Request(url, init));
      },
      env: io.env, stdout: (s: string) => out.push(s), stderr: (s: string) => errs.push(s), readConfig: io.readConfig, signal: ac.signal,
    } as never);
    await new Promise((r) => setTimeout(r, 100));
    fail = 1;
    await fs.writeFile(path.join(dir, 'data.json'), '{"day":7}');
    await until(async () => (await current(id)).version === 2);
    expect(errs.join('')).toMatch(/retrying/);
    ac.abort();
    expect(await done).toBe(0);
  });
});
