import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Ctx } from '@/domain/ctx';
import { createApiToken } from '@/auth/tokens';
import { publishArtifact, updateArtifact } from '@/domain/artifacts';
import { gitExport } from '@/content/git-export';
import { handleGitExport } from '@/mcp/export-http';
import { handleMcp } from '@/mcp/http';
import { main } from '../../cli/ag.mjs';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
let tmp: string;
beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  await s.user('m');
  await s.user('stranger');
  await s.entity('acme', 'm');
  await s.member('acme', 'm');
  await ctx.db.updateTable('users').set({ name: 'Ann <Admin>' }).where('id', '=', 'm').execute(); // angle brackets: not allowed in a git name
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ag-git-'));
});
afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
  await cleanup();
});

const png = crypto.randomBytes(2048);
const git = (dir: string, ...args: string[]) => execFileSync('git', args, { cwd: dir }).toString();
const gitBytes = (dir: string, ...args: string[]) => execFileSync('git', args, { cwd: dir });

async function history() {
  const m = { userId: 'm' };
  const { artifact } = await publishArtifact(ctx, m, { entityId: 'acme', title: 'Site', kind: 'html', message: 'First draft', files: [
    { path: 'index.html', content: '<h1>one</h1>', encoding: 'utf8' },
    { path: 'a.css', content: 'h1{}', encoding: 'utf8' },
    { path: 'img/logo.png', content: png.toString('base64'), encoding: 'base64' },
    { path: 'notes/a "quoted" café.md', content: '# notes', encoding: 'utf8' },
  ] });
  // v2: a.css moved (same content), index changed.
  await updateArtifact(ctx, m, { artifactId: artifact.id, message: 'Move styles', files: [
    { path: 'index.html', content: '<h1>two</h1>', encoding: 'utf8' },
    { path: 'style/a.css', content: 'h1{}', encoding: 'utf8' },
    { path: 'img/logo.png', content: png.toString('base64'), encoding: 'base64' },
    { path: 'notes/a "quoted" café.md', content: '# notes', encoding: 'utf8' },
  ] });
  // v3: no note; the notes file removed.
  await updateArtifact(ctx, m, { artifactId: artifact.id, partial: true, files: [], remove: ['notes/a "quoted" café.md'] });
  return artifact.id;
}

function ag(args: string[], token: string) {
  let out = '';
  let err = '';
  const io = {
    fetch: (url: string, init: RequestInit) => {
      const m = /\/api\/artifacts\/([^/]+)\/git-export$/.exec(new URL(url).pathname);
      return m ? handleGitExport(ctx, new Request(url, init), decodeURIComponent(m[1])) : handleMcp(ctx, new Request(url, init));
    },
    env: { AG_URL: 'http://localhost:3000', AG_TOKEN: token }, stdout: (s: string) => { out += s; }, stderr: (s: string) => { err += s; }, readConfig: async () => ({}),
  };
  return main(args, io as never).then((code: number) => ({ code, out, err }));
}

describe('git export', () => {
  it('ag export builds a repository: one commit per version, tags, exact files, latest checked out', async () => {
    const id = await history();
    const { token } = await createApiToken(ctx, { userId: 'm' }, { name: 't', scope: 'read' }); // read tokens may export
    const dir = path.join(tmp, 'repo');
    const r = await ag(['export', id, dir], token);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual({ dir, versions: 3, branch: 'main' });

    expect(git(dir, 'log', '--format=%s|%an|%ae|%(trailers:key=ArtifactGate-Version,valueonly)').trim().split('\n').map((l) => l.trim()).filter(Boolean))
      .toEqual(['v3|Ann Admin||3', 'Move styles|Ann Admin||2', 'First draft|Ann Admin||1']); // no email in an export
    expect(git(dir, 'tag').trim().split('\n')).toEqual(['v1', 'v2', 'v3']);
    expect(git(dir, 'show', 'v1:index.html')).toBe('<h1>one</h1>');
    expect(git(dir, 'show', 'v1:notes/a "quoted" café.md')).toBe('# notes');
    expect(gitBytes(dir, 'show', 'v2:img/logo.png').equals(png)).toBe(true);
    expect(git(dir, 'diff', '--name-status', '-M', 'v1', 'v2').trim().split('\n').sort()).toEqual(['M\tindex.html', 'R100\ta.css\tstyle/a.css']);
    expect(git(dir, 'ls-files').trim().split('\n')).toEqual(['img/logo.png', 'index.html', 'style/a.css']);
    expect(await fs.readFile(path.join(dir, 'index.html'), 'utf8')).toBe('<h1>two</h1>'); // working tree = latest
    expect(git(dir, 'status', '--porcelain')).toBe('');
    expect(git(dir, 'fsck', '--strict').trim()).toBe('');
  });

  it('each distinct content is sent once', async () => {
    const id = await history();
    const { stream, versions } = await gitExport(ctx, { userId: 'm' }, id);
    const text = Buffer.from(await new Response(stream).arrayBuffer()).toString('latin1');
    expect(versions).toBe(3);
    expect(text.match(/^blob$/gm)).toHaveLength(5); // index v1, index v2, css, png, notes
    expect(text.match(/^commit refs\/heads\/main$/gm)).toHaveLength(3);
    expect(text.startsWith('feature done\n') && text.endsWith('done\n')).toBe(true);
  });

  it('refuses without a token, for someone without access, and into a folder that is not empty', async () => {
    const id = await history();
    const noAuth = await handleGitExport(ctx, new Request(`http://localhost:3000/api/artifacts/${id}/git-export`), id);
    expect(noAuth.status).toBe(401);
    const { token: other } = await createApiToken(ctx, { userId: 'stranger' }, { name: 't', scope: 'write' });
    const res = await handleGitExport(ctx, new Request('http://x', { headers: { authorization: `Bearer ${other}` } }), id);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found: artifact not found' });
    const denied = await ag(['export', id, path.join(tmp, 'nope')], other);
    expect(denied.code).toBe(1);
    expect(denied.err).toMatch(/not_found/);

    const { token } = await createApiToken(ctx, { userId: 'm' }, { name: 't2', scope: 'write' });
    await fs.writeFile(path.join(tmp, 'keep.txt'), 'x');
    const busy = await ag(['export', id, tmp], token);
    expect(busy.code).toBe(2);
    expect(busy.err).toMatch(/is not empty/);
  });
});
