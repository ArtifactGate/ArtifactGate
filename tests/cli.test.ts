import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Ctx } from '@/domain/ctx';
import { handleMcp } from '@/mcp/http';
import { createApiToken } from '@/auth/tokens';
import { main } from '../cli/ag.mjs';
import { seed, testCtx } from './helpers/seed';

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
  ({ token } = await createApiToken(ctx, { userId: 'm' }, { name: 'cli', scope: 'write' }));
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ag-cli-'));
});
afterEach(async () => {
  await cleanup();
  await fs.rm(dir, { recursive: true, force: true });
});

async function ag(args: string[], tok = token) {
  let out = '';
  let err = '';
  const code: number = await main(args, {
    fetch: (url: string, init: RequestInit) => handleMcp(ctx, new Request(url, init)),
    env: { AG_URL: 'http://localhost:3000', AG_TOKEN: tok },
    stdout: (s: string) => { out += s; },
    stderr: (s: string) => { err += s; },
    readConfig: async () => ({}),
  });
  return { code, out, err, json: () => JSON.parse(out) };
}

describe('ag cli', () => {
  it('publishes a directory with a binary file and reads it back byte-identical', async () => {
    const site = path.join(dir, 'site');
    await fs.mkdir(site);
    await fs.writeFile(path.join(site, 'index.html'), '<h1>Hi</h1><img src="logo.png">');
    const png = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
    await fs.writeFile(path.join(site, 'logo.png'), png);
    await fs.writeFile(path.join(site, '.DS_Store'), 'junk');

    const pub = await ag(['publish', site, '--entity', 'acme', '--title', 'Site', '--project', 'demo', '--tag', 'ui']);
    expect(pub.err).toBe('');
    expect(pub.code).toBe(0);
    const { artifact_id, version, tags } = pub.json();
    expect(version).toBe(1);
    expect(tags).toEqual(['ui']);

    const get = (await ag(['get', artifact_id])).json();
    expect(get.files.map((f: { path: string }) => f.path).sort()).toEqual(['index.html', 'logo.png']);

    const outFile = path.join(dir, 'out.png');
    expect((await ag(['read', artifact_id, 'logo.png', '--out', outFile])).code).toBe(0);
    expect(Buffer.compare(await fs.readFile(outFile), png)).toBe(0);
  });

  it('publishes a markdown file and updates it', async () => {
    const md = path.join(dir, 'plan.md');
    await fs.writeFile(md, '# one');
    const { artifact_id } = (await ag(['publish', md, '--entity', 'acme', '--title', 'Plan'])).json();
    await fs.writeFile(md, '# two');
    const up = await ag(['update', artifact_id, md, '-m', 'second']);
    expect(up.code).toBe(0);
    expect(up.json().version).toBe(2);
    expect((await ag(['get', artifact_id])).json().entry_text).toBe('# two');
    expect((await ag(['list', 'acme'])).json()).toHaveLength(1);
  });

  it('runs the comment loop', async () => {
    const md = path.join(dir, 'p.md');
    await fs.writeFile(md, '# plan text');
    const { artifact_id } = (await ag(['publish', md, '--entity', 'acme', '--title', 'P'])).json();
    const { comment_id } = (await ag(['comment', artifact_id, 'Fix this', '--quote', 'plan text', '--file', 'index.md'])).json();
    expect((await ag(['reply', comment_id, 'done'])).code).toBe(0);
    const open = (await ag(['comments', artifact_id, '--unresolved'])).json();
    expect(open).toHaveLength(1);
    expect(open[0].replies).toHaveLength(1);
    expect((await ag(['resolve', comment_id])).code).toBe(0);
    expect((await ag(['comments', artifact_id, '--unresolved'])).json()).toEqual([]);
  });

  it('fails cleanly on a bad token without echoing it', async () => {
    const bad = 'ag_not-a-real-token-value';
    const r = await ag(['entities'], bad);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/unauthorized/);
    expect(r.err).not.toContain(bad);
  });

  it('reports tool errors and usage errors', async () => {
    const r = await ag(['get', 'missing']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/not_found/i);
    expect((await ag(['frobnicate'])).code).toBe(2);
    expect((await ag(['publish', dir])).code).toBe(2); // missing --entity/--title
  });

  it('surfaces a directory without an entry file as a tool error', async () => {
    await fs.writeFile(path.join(dir, 'a.css'), 'body{}');
    const r = await ag(['publish', dir, '--entity', 'acme', '--title', 'X', '--kind', 'html']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/index\.html/);
  });
});
