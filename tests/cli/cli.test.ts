import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Ctx } from '@/domain/ctx';
import { handleMcp } from '@/mcp/http';
import { createApiToken } from '@/auth/tokens';
import { publishArtifact, readArtifactFile } from '@/domain/artifacts';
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

  it('folders: create, publish into, list, move, rename, delete', async () => {
    const md = path.join(dir, 'note.md');
    await fs.writeFile(md, '# note');
    expect((await ag(['project', 'create', 'acme', 'Docs'])).code).toBe(0);
    expect((await ag(['folder', 'create', 'acme', 'Reports', '--project', 'docs'])).json()).toMatchObject({ folder: 'reports' });
    const pub = (await ag(['publish', md, '--entity', 'acme', '--title', 'Q1', '--project', 'docs', '--folder', 'reports/2026'])).json();
    expect(pub.folder).toBe('reports/2026');
    expect((await ag(['folders', 'acme', '--project', 'docs'])).json().map((f: { path: string }) => f.path)).toEqual(['reports', 'reports/2026']);
    expect((await ag(['list', 'acme', '--project', 'docs', '--folder', 'reports/2026'])).json()).toHaveLength(1);
    expect((await ag(['move', pub.artifact_id, '--entity', 'acme', '--project', 'docs', '--folder', 'reports'])).json()).toMatchObject({ folder: 'reports' });
    expect((await ag(['folder', 'rename', 'acme', 'reports', 'Annual', '--project', 'docs'])).json()).toEqual({ folder: 'reports', name: 'Annual' });
    expect((await ag(['folder', 'delete', 'acme', 'reports', '--project', 'docs'])).json()).toMatchObject({ deleted: true, artifacts: 1, folders: 2 });
    // Usage errors never reach the server.
    expect((await ag(['folder', 'create', 'acme', 'X'])).code).toBe(2);
    expect((await ag(['move', pub.artifact_id])).code).toBe(2);
    expect((await ag(['move', pub.artifact_id, '--no-project', '--folder', 'x'])).code).toBe(2);
  });

  it('read --out fetches a large file in chunks; lists take --limit/--offset and note more on stderr; output is indented', async () => {
    const bytes = crypto.randomBytes(5 * 1024 * 1024 + 123); // three 2 MB reads
    const { artifact: { id: artifact_id } } = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'acme', title: 'Big', kind: 'file', files: [{ path: 'big.bin', bytes }] });
    const ents = await ag(['entities']);
    expect(ents.out).toMatch(/^\[\n {2}\{/); // pretty-printed for people (the server sends compact JSON)
    const outFile = path.join(dir, 'big.out');
    const read = await ag(['read', artifact_id, 'big.bin', '--out', outFile]);
    expect(read.code).toBe(0);
    expect(read.json()).toMatchObject({ size: bytes.byteLength, written: outFile });
    expect(Buffer.compare(await fs.readFile(outFile), bytes)).toBe(0);
    const part = (await ag(['read', artifact_id, 'big.bin', '--max-bytes', '10', '--offset', '0'])).json();
    expect(part).toMatchObject({ truncated: true, next_offset: 10 });

    await publishArtifact(ctx, { userId: 'm' }, { entityId: 'acme', title: 'Big2', kind: 'markdown', files: [{ path: 'index.md', content: '# b', encoding: 'utf8' }] });
    const page = await ag(['list', 'acme', '--limit', '1']);
    expect(page.json()).toHaveLength(1);
    expect(page.err).toBe('ag: More results: call again with offset 1.\n');
    expect((await ag(['list', 'acme', '--offset', '-1'])).code).toBe(2);
  });

  it('a server that never answers times out (--timeout / AG_TIMEOUT) instead of hanging', async () => {
    let err = '';
    const hang = (_url: string, init: RequestInit) => new Promise<Response>((_, reject) => {
      init.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    });
    const run = (args: string[], env: Record<string, string> = {}) => main(args, {
      fetch: hang, env: { AG_URL: 'http://localhost:3000', AG_TOKEN: token, ...env },
      stdout: () => {}, stderr: (t: string) => { err += t; }, readConfig: async () => ({}),
    });
    expect(await run(['entities', '--timeout', '0.05'])).toBe(1);
    expect(err).toMatch(/timed out after 0\.05 s waiting for http:\/\/localhost:3000\/mcp \(raise it with --timeout or AG_TIMEOUT\)/);
    err = '';
    expect(await run(['entities'], { AG_TIMEOUT: '0.05' })).toBe(1);
    expect(err).toMatch(/timed out after 0\.05 s/);
    expect(await run(['entities', '--timeout', 'soon'])).toBe(2);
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

  it('lists versions, restores one, and refuses a stale --expect', async () => {
    const md = path.join(dir, 'v.md');
    await fs.writeFile(md, '# one');
    const { artifact_id } = (await ag(['publish', md, '--entity', 'acme', '--title', 'V'])).json();
    await fs.writeFile(md, '# two');
    expect((await ag(['update', artifact_id, md, '--expect', '1'])).json().version).toBe(2);
    const stale = await ag(['update', artifact_id, md, '--expect', '1']);
    expect(stale.code).toBe(1);
    expect(stale.err).toMatch(/conflict: artifact is at v2, not v1/);
    expect((await ag(['update', artifact_id, md, '--expect', 'x'])).code).toBe(2);
    expect((await ag(['restore', artifact_id, '1', '--expect', '2'])).json().version).toBe(3);
    expect((await ag(['restore', artifact_id])).code).toBe(2);
    expect((await ag(['versions', artifact_id])).json().map((v: { version: number }) => v.version)).toEqual([3, 2, 1]);
    expect((await ag(['get', artifact_id])).json().entry_text).toBe('# one');
  });

  it('renames, archives and unarchives a project', async () => {
    const md = path.join(dir, 'r.md');
    await fs.writeFile(md, '# r');
    await ag(['publish', md, '--entity', 'acme', '--title', 'R', '--project', 'ops']);
    expect((await ag(['project', 'rename', 'acme', 'ops', 'Operations'])).json()).toEqual({ project: 'ops', name: 'Operations' });
    expect((await ag(['project', 'archive', 'acme', 'ops'])).json()).toEqual({ project: 'ops', archived: true });
    expect((await ag(['projects', 'acme'])).json()).toEqual([]);
    expect((await ag(['projects', 'acme', '--archived'])).json()).toMatchObject([{ slug: 'ops', archived: true }]);
    expect((await ag(['project', 'unarchive', 'acme', 'ops'])).json()).toEqual({ project: 'ops', archived: false });
    expect((await ag(['project', 'delete', 'acme', 'ops'])).code).toBe(2);
    expect((await ag(['project', 'rename', 'acme', 'ops'])).code).toBe(2);
  });

  it('searches titles and content', async () => {
    const md = path.join(dir, 's.md');
    await fs.writeFile(md, '# Notes\n\nTelemetry budget for Q4');
    const { artifact_id } = (await ag(['publish', md, '--entity', 'acme', '--title', 'Notes'])).json();
    const r = await ag(['search', 'telemetry', '--entity', 'acme', '--limit', '5']);
    expect(r.code).toBe(0);
    expect(r.json().map((h: { artifact_id: string }) => h.artifact_id)).toContain(artifact_id);
    expect((await ag(['search'])).code).toBe(2);
    expect((await ag(['search', 'x', '--limit', '0'])).code).toBe(2);
  });

  // Root reads any file, so the permission error can't happen: skipped visibly instead of passing without checking.
  it.skipIf(process.getuid?.() === 0)('a local file error prints the message, not a stack trace', async () => {
    const unreadable = path.join(dir, 'locked');
    await fs.mkdir(unreadable);
    await fs.writeFile(path.join(unreadable, 'index.html'), 'x');
    await fs.chmod(path.join(unreadable, 'index.html'), 0o000);
    try {
      const r = await ag(['publish', unreadable, '--entity', 'acme', '--title', 'Locked']);
      expect(r.code).toBe(1);
      expect(r.err).toMatch(/^ag: EACCES/);
      expect(r.err).not.toMatch(/\n\s+at /);
    } finally {
      await fs.chmod(path.join(unreadable, 'index.html'), 0o600);
    }
  });

  it('skips symlinks in a published folder and says so; refuses an empty --quote', async () => {
    const site = path.join(dir, 'linked');
    await fs.mkdir(site);
    await fs.writeFile(path.join(site, 'index.html'), '<h1>x</h1>');
    await fs.writeFile(path.join(dir, 'secret.txt'), 'outside the folder');
    await fs.symlink(path.join(dir, 'secret.txt'), path.join(site, 'secret.txt'));
    const pub = await ag(['publish', site, '--entity', 'acme', '--title', 'Linked']);
    expect(pub.code).toBe(0);
    expect(pub.err).toMatch(/skipped 1 symlink\(s\), not followed: secret\.txt/);
    const files = (await ag(['get', pub.json().artifact_id])).json().files.map((f: { path: string }) => f.path);
    expect(files).toEqual(['index.html']);

    const empty = await ag(['comment', pub.json().artifact_id, 'x', '--quote', '', '--file', 'index.html']);
    expect(empty.code).toBe(2);
    expect(empty.err).toMatch(/--quote must not be empty/);

  });

  it('diff, thread, edit/delete comment, project create, capabilities, delete', async () => {
    const md = path.join(dir, 'd.md');
    await fs.writeFile(md, '# a');
    const { artifact_id } = (await ag(['publish', md, '--entity', 'acme', '--title', 'D'])).json();
    await fs.writeFile(md, '# b');
    await ag(['update', artifact_id, md]);
    expect((await ag(['diff', artifact_id, '1'])).json().files[0].diff).toContain('+# b');
    const { comment_id } = (await ag(['comment', artifact_id, 'hey'])).json();
    expect((await ag(['edit-comment', comment_id, 'hey there'])).code).toBe(0);
    expect((await ag(['thread', comment_id])).json()).toMatchObject({ body: 'hey there' });
    expect((await ag(['delete-comment', comment_id])).code).toBe(0);
    expect((await ag(['project', 'create', 'acme', 'Side Quest'])).json()).toMatchObject({ project: 'side-quest' });
    expect((await ag(['capabilities'])).json().kinds.file).toBeTruthy();
    expect((await ag(['delete', artifact_id])).json()).toMatchObject({ deleted: true });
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
    await ag(['comment', artifact_id, 'another']);
    await ag(['comment', artifact_id, 'and another']);
    expect((await ag(['resolve', artifact_id, '--all'])).json()).toMatchObject({ count: 2 });
    expect((await ag(['resolve', artifact_id, '--all', '--reopen'])).err).toMatch(/one by one/);
    expect((await ag(['comments', artifact_id, '--unresolved'])).json()).toEqual([]);
  });

  it('pins a comment to a region of an image with --region', async () => {
    const png = path.join(dir, 'shot.png');
    await fs.writeFile(png, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const { artifact_id } = (await ag(['publish', png, '--entity', 'acme', '--title', 'Shot'])).json();
    expect((await ag(['comment', artifact_id, 'here', '--region', '0.1,0.2,0,0', '--file', 'shot.png'])).code).toBe(0);
    expect((await ag(['comments', artifact_id])).json()[0].anchor).toEqual({ file: 'shot.png', region: { x: 0.1, y: 0.2, w: 0, h: 0 } });
    expect((await ag(['comment', artifact_id, 'x', '--region', '0.1,2,0,0', '--file', 'shot.png'])).err).toMatch(/--region is x,y,w,h/);
    expect((await ag(['comment', artifact_id, 'x', '--region', '0,0,0,0', '--quote', 'q', '--file', 'shot.png'])).err).toMatch(/not both/);
  });

  it('runs the dispatch inbox/claim/done loop and validates args', async () => {
    const { enqueueDispatch } = await import('@/domain/dispatch');
    const md = path.join(dir, 'd.md');
    await fs.writeFile(md, '# dispatch plan');
    const { artifact_id } = (await ag(['publish', md, '--entity', 'acme', '--title', 'Dispatch Doc'])).json();
    const { comment_id } = (await ag(['comment', artifact_id, 'Update copy'])).json();
    const queued = await enqueueDispatch(ctx, { userId: 'm' }, { artifactId: artifact_id, commentId: comment_id, note: 'Check copy' });

    const inbox = await ag(['inbox', '--entity', 'acme']);
    expect(inbox.code).toBe(0);
    expect(inbox.json().map((d: { dispatch_id: string }) => d.dispatch_id)).toEqual([queued.id]);

    const claimed = await ag(['claim', '--artifact', artifact_id, '--lease', '120']);
    expect(claimed.code).toBe(0);
    expect(claimed.json()).toMatchObject({ claimed: true, dispatch: { dispatch_id: queued.id, status: 'claimed' } });

    await fs.writeFile(md, '# dispatch plan v2');
    const { version } = (await ag(['update', artifact_id, md, '-m', 'addressed'])).json();
    const done = await ag(['done', queued.id, '-m', 'Updated copy', '--version', String(version)]);
    expect(done.code).toBe(0);
    expect(done.json()).toMatchObject({ dispatch_id: queued.id, status: 'done', resolved_version: 2 });

    expect((await ag(['inbox', '--status', 'bogus'])).code).toBe(2);
    expect((await ag(['done'])).code).toBe(2);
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

  it('refuses a token with control characters without printing it', async () => {
    const r = await ag(['entities'], `${token}\ngarbage`);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/invalid characters/);
    expect(r.err).not.toContain(token.slice(3, 15));
  });

  it('never shows config file contents when it is not JSON, and skips it when env is set', async () => {
    const secret = 'ag_SUPERSECRETVALUE';
    const cfgDir = path.join(dir, 'xdg', 'artifactgate');
    await fs.mkdir(cfgDir, { recursive: true });
    await fs.writeFile(path.join(cfgDir, 'config.json'), secret);
    const io = (env: Record<string, string>) => {
      const o = { err: '', out: '' };
      return { o, io: { fetch: (url: string, init: RequestInit) => handleMcp(ctx, new Request(url, init)), env: { XDG_CONFIG_HOME: path.join(dir, 'xdg'), ...env }, stdout: (s: string) => { o.out += s; }, stderr: (s: string) => { o.err += s; } } };
    };
    const a = io({});
    expect(await main(['entities'], a.io)).toBe(2);
    expect(a.o.err).toMatch(/not valid JSON/);
    expect(a.o.err).not.toContain('SUPERSE');
    const b = io({ AG_URL: 'http://localhost:3000', AG_TOKEN: token });
    expect(await main(['entities'], b.io)).toBe(0);
  });

  it('explains a rate limit with the wait time', async () => {
    let err = '';
    const code = await main(['entities'], {
      fetch: async () => new Response('{"error":"rate limited"}', { status: 429, headers: { 'retry-after': '42' } }),
      env: { AG_URL: 'http://x', AG_TOKEN: token }, stdout: () => {}, stderr: (s: string) => { err += s; }, readConfig: async () => ({}),
    });
    expect(code).toBe(1);
    expect(err).toMatch(/rate limited.*42 s/);
  });

  it('does not follow redirects', async () => {
    let seen: RequestInit | undefined;
    const code = await main(['entities'], {
      fetch: async (_u: string, init: RequestInit) => { seen = init; return new Response('{}', { status: 200 }); },
      env: { AG_URL: 'http://x', AG_TOKEN: token }, stdout: () => {}, stderr: () => {}, readConfig: async () => ({}),
    });
    expect(code).toBe(0);
    expect(seen?.redirect).toBe('error');
  });

  it('stores non-UTF-8 text files in a directory byte-identical', async () => {
    const site = path.join(dir, 'l1');
    await fs.mkdir(site);
    await fs.writeFile(path.join(site, 'index.html'), '<p>hi</p>');
    const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9]); // "café" in Latin-1
    await fs.writeFile(path.join(site, 'notes.txt'), latin1);
    const { artifact_id } = (await ag(['publish', site, '--entity', 'acme', '--title', 'L1'])).json();
    const { bytes } = await readArtifactFile(ctx, { userId: 'm' }, { artifactId: artifact_id, path: 'notes.txt' });
    expect(Buffer.compare(Buffer.from(bytes), latin1)).toBe(0);
  });

  it('publishes a single PDF (or any non-page file) as a file artifact, byte-identical; refuses a non-UTF-8 page', async () => {
    const pdf = path.join(dir, 'report.pdf');
    const bytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0xff, 0x00, 0x0a]);
    await fs.writeFile(pdf, bytes);
    const pub = await ag(['publish', pdf, '--entity', 'acme', '--title', 'R']);
    expect(pub.code).toBe(0);
    const { artifact_id } = pub.json();
    const meta = (await ag(['get', artifact_id])).json();
    expect(meta).toMatchObject({ kind: 'file', files: [{ path: 'report.pdf', content_type: 'application/pdf', size: bytes.length }], entry_text: null });
    const back = (await ag(['read', artifact_id, 'report.pdf'])).json();
    expect(Buffer.from(back.content, back.encoding === 'base64' ? 'base64' : 'utf8')).toEqual(bytes);

    const notes = path.join(dir, 'notes.txt');
    await fs.writeFile(notes, 'plain notes');
    const asFile = (await ag(['publish', notes, '--entity', 'acme', '--title', 'N', '--kind', 'file'])).json();
    expect((await ag(['get', asFile.artifact_id])).json()).toMatchObject({ kind: 'file', files: [{ path: 'notes.txt' }], entry_text: 'plain notes' });
    await fs.writeFile(notes, 'newer notes');
    expect((await ag(['update', asFile.artifact_id, notes])).code).toBe(0); // text content keeps the file's name
    expect((await ag(['get', asFile.artifact_id])).json()).toMatchObject({ version: 2, files: [{ path: 'notes.txt' }], entry_text: 'newer notes' });

    const bad = path.join(dir, 'bad.html');
    await fs.writeFile(bad, Buffer.from([0x3c, 0x70, 0xe9]));
    const r = await ag(['publish', bad, '--entity', 'acme', '--title', 'B']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/UTF-8/);
  });

  it('surfaces a directory without an entry file as a tool error', async () => {
    await fs.writeFile(path.join(dir, 'a.css'), 'body{}');
    const r = await ag(['publish', dir, '--entity', 'acme', '--title', 'X', '--kind', 'html']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/index\.html/);
  });
});
