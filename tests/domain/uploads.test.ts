import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Ctx, Actor } from '@/domain/ctx';
import { buildMcpServer } from '@/mcp/server';
import { handleMcp } from '@/mcp/http';
import { handleUploadPut } from '@/mcp/upload-http';
import { bigBodySlot, MAX_BIG_POSTS_PER_USER } from '@/mcp/http';
import { createApiToken } from '@/auth/tokens';
import { publishArtifact, readArtifactFile, updateArtifact } from '@/domain/artifacts';
import { beginUpload, claimUpload, commitHook, isCommitted, putUploadFile } from '@/domain/uploads';
import { runGc } from '@/jobs/gc';
import { main } from '../../cli/ag.mjs';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
let blobDir: string;
let token: string;
beforeEach(async () => {
  ({ ctx, cleanup, blobDir } = await testCtx());
  const s = seed(ctx.db);
  await s.user('m');
  await s.user('other');
  await s.entity('acme', 'm');
  await s.member('acme', 'm');
  await s.member('acme', 'other');
  ({ token } = await createApiToken(ctx, { userId: 'm' }, { name: 't', scope: 'write' }));
});
afterEach(async () => cleanup());

async function connect(actor: Actor) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildMcpServer(ctx, actor).connect(a);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(b);
  return client;
}
type Res = { isError?: boolean; content: { type: string; text: string }[] };
const call = async (c: Client, name: string, args: object) => (await c.callTool({ name, arguments: args as Record<string, unknown> })) as Res;
const json = (r: Res) => { if (r.isError) throw new Error(r.content[0].text); return JSON.parse(r.content[0].text); };
const err = (r: Res) => (r.isError ? r.content[0].text : '(no error)');
const sha = (b: Uint8Array | string) => crypto.createHash('sha256').update(b).digest('hex');
const put = (id: string, s: string, body: Uint8Array | string, tok = token) =>
  handleUploadPut(ctx, new Request(`http://localhost:3000/api/uploads/${id}/files/${s}`, { method: 'PUT', body: body as BodyInit, headers: { authorization: `Bearer ${tok}` } }), id, s);

const site = { 'index.html': '<h1>Big</h1><img src="a.png">', 'a.png': crypto.randomBytes(3000) } as Record<string, string | Buffer>;
const declare = (files: Record<string, string | Buffer>) => Object.entries(files).map(([p, b]) => ({ path: p, sha256: sha(b), size: Buffer.byteLength(b) }));

describe('staged uploads', () => {
  it('begin → PUT only what is missing → commit publishes; unchanged files are never sent again', async () => {
    const c = await connect({ userId: 'm', tokenId: 'x', tokenScope: 'write' });
    const b = json(await call(c, 'begin_upload', { entity: 'acme', project: 'demo', title: 'Big', kind: 'html', tags: ['x'], files: declare(site) }));
    expect(b.missing.map((m: { path: string }) => m.path).sort()).toEqual(['a.png', 'index.html']);
    expect(b.upload_url).toBe(`http://localhost:3000/api/uploads/${b.upload_id}/files/{sha256}`);
    // Not everything sent yet: commit says what is missing and the upload stays usable.
    expect((await put(b.upload_id, sha(site['index.html']), site['index.html'])).status).toBe(200);
    expect(err(await call(c, 'commit_upload', { upload_id: b.upload_id }))).toMatch(/not uploaded yet: a.png/);
    expect((await put(b.upload_id, sha(site['a.png']), site['a.png'])).status).toBe(200);
    const r = json(await call(c, 'commit_upload', { upload_id: b.upload_id }));
    expect(r).toMatchObject({ version: 1, entity: 'acme', project: 'demo', tags: ['x'] });
    expect(Buffer.from((await readArtifactFile(ctx, { userId: 'm' }, { artifactId: r.artifact_id, path: 'a.png' })).bytes)).toEqual(site['a.png']);
    expect(json(await call(c, 'commit_upload', { upload_id: b.upload_id }))).toEqual(r); // repeat: same answer, no second artifact
    expect(await ctx.db.selectFrom('artifacts').select('id').where('title', '=', 'Big').execute()).toHaveLength(1);

    // A new version changing one file: only that one is missing.
    const v2 = { ...site, 'index.html': '<h1>Bigger</h1>' };
    const u = json(await call(c, 'begin_upload', { artifact_id: r.artifact_id, expected_version: 1, message: 'more', files: declare(v2) }));
    expect(u.missing).toEqual([{ path: 'index.html', sha256: sha(v2['index.html']), size: 15 }]);
    // Base64 path for MCP-only clients.
    json(await call(c, 'upload_file', { upload_id: u.upload_id, sha256: sha(v2['index.html']), content: Buffer.from(v2['index.html']).toString('base64') }));
    expect(json(await call(c, 'commit_upload', { upload_id: u.upload_id }))).toMatchObject({ version: 2 });
  });

  it('idempotency key: same request → same upload; different request → conflict', async () => {
    const c = await connect({ userId: 'm' });
    const args = { entity: 'acme', title: 'K', kind: 'markdown', files: declare({ 'index.md': '# k' }), idempotency_key: 'run-12345678' };
    const a = json(await call(c, 'begin_upload', args));
    const again = json(await call(c, 'begin_upload', args));
    expect(again).toMatchObject({ upload_id: a.upload_id, reused: true });
    expect(err(await call(c, 'begin_upload', { ...args, title: 'Other' }))).toMatch(/already used for a different upload/);
    expect(err(await call(c, 'begin_upload', { ...args, idempotency_key: 'short' }))).toMatch(/8-128/);
  });

  it('a big PUT needs one of the big-body slots it shares with /mcp', async () => {
    const c = await connect({ userId: 'm' });
    const big = crypto.randomBytes(1_048_577);
    const b = json(await call(c, 'begin_upload', { entity: 'acme', title: 'Big', kind: 'file', files: [{ path: 'b.bin', sha256: sha(big), size: big.length }] }));
    const slots = Array.from({ length: MAX_BIG_POSTS_PER_USER }, () => bigBodySlot(ctx, 'm'));
    for (const s of slots) expect(s.enter()).toBe(true);
    expect((await put(b.upload_id, sha(big), big)).status).toBe(429);
    for (const s of slots) s.release();
    expect((await put(b.upload_id, sha(big), big)).status).toBe(200);
  });

  it('PUT checks: token, owner, declared sha, size and content; read tokens and strangers get nothing', async () => {
    const c = await connect({ userId: 'm' });
    const body = 'hello world';
    const b = json(await call(c, 'begin_upload', { entity: 'acme', title: 'P', kind: 'file', files: [{ path: 'h.txt', sha256: sha(body), size: body.length }] }));
    expect((await put(b.upload_id, sha(body), body, 'ag_' + 'x'.repeat(43))).status).toBe(401);
    const otherTok = (await createApiToken(ctx, { userId: 'other' }, { name: 'o', scope: 'write' })).token;
    expect((await put(b.upload_id, sha(body), body, otherTok)).status).toBe(404);
    const readTok = (await createApiToken(ctx, { userId: 'm' }, { name: 'r', scope: 'read' })).token;
    expect((await put(b.upload_id, sha(body), body, readTok)).status).toBe(403);
    expect((await put(b.upload_id, sha('nope'), 'nope')).status).toBe(400); // not declared
    expect((await put(b.upload_id, sha(body), body + '!')).status).toBe(413); // over the declared size
    const wrong = 'hello WORLD';
    const r = await put(b.upload_id, sha(body), wrong);
    expect(r.status).toBe(400);
    expect((await r.json()).error).toMatch(/hashes to/);
    expect((await put(b.upload_id, sha(body), body)).status).toBe(200);
    expect(err(await call(await connect({ userId: 'other' }), 'commit_upload', { upload_id: b.upload_id }))).toMatch(/upload not found/);
  });

  it('declared files follow the same rules as publish; the size cap counts declared bytes', async () => {
    const c = await connect({ userId: 'm' });
    expect(err(await call(c, 'begin_upload', { entity: 'acme', title: 'X', kind: 'html', files: declare({ 'a.html': 'x' }) }))).toMatch(/needs an index.html/);
    expect(err(await call(c, 'begin_upload', { entity: 'acme', title: 'X', kind: 'html', files: [{ path: '../x.html', sha256: sha('x'), size: 1 }] }))).toMatch(/path/);
    expect(err(await call(c, 'begin_upload', { entity: 'acme', title: 'X', kind: 'file', files: [{ path: 'a.png', sha256: sha('x'), size: ctx.config.maxUploadBytes + 1 }] }))).toMatch(/limit is/);
    expect(err(await call(c, 'begin_upload', { entity: 'acme', title: 'X', kind: 'file', files: [{ path: 'a.png', sha256: 'zz', size: 1 }] }))).toMatch(/64 hex/);
    expect(err(await call(c, 'begin_upload', { entity: 'acme', title: 'X', kind: 'html', files: declare({ 'index.html': 'x' }), artifact_id: 'a1' }))).toMatch(/leave out/);
    expect(err(await call(await connect({ userId: 'm', tokenId: 't', tokenScope: 'read' }), 'begin_upload', { entity: 'acme', title: 'X', kind: 'markdown', files: declare({ 'index.md': 'x' }) }))).toMatch(/read-only/);
  });

  it('only the target artifact\'s own contents count as present: no probing other content, no lying about sizes', async () => {
    const c = await connect({ userId: 'm' });
    const secret = 'salary: 123456';
    const other = await publishArtifact(ctx, { userId: 'other' }, { entityId: 'acme', title: 'Secret', kind: 'file', files: [{ path: 's.txt', content: secret, encoding: 'utf8' }] });
    void other;
    // A new artifact: everything is "missing", even content the server holds elsewhere.
    const b = json(await call(c, 'begin_upload', { entity: 'acme', title: 'Probe', kind: 'file', files: [{ path: 's.txt', sha256: sha(secret), size: secret.length }] }));
    expect(b.missing).toHaveLength(1);
    // Committing without sending it must not take the other artifact's bytes from the shared store.
    expect(err(await call(c, 'commit_upload', { upload_id: b.upload_id }))).toMatch(/not uploaded yet: s\.txt/);
    // A lied size for content the store holds is refused the same way, even once sent as declared elsewhere.
    const lie = json(await call(c, 'begin_upload', { entity: 'acme', title: 'Probe2', kind: 'file', files: [{ path: 's.txt', sha256: sha(secret), size: 1 }] }));
    expect(err(await call(c, 'commit_upload', { upload_id: lie.upload_id }))).toMatch(/not uploaded yet/);
    // Once actually sent, the same upload commits (and a retried begin no longer lists it as missing).
    expect(json(await call(c, 'upload_file', { upload_id: b.upload_id, sha256: sha(secret), content: Buffer.from(secret).toString('base64') })).size).toBe(secret.length);
    expect(json(await call(c, 'commit_upload', { upload_id: b.upload_id })).artifact_id).toBeTruthy();
    // Own artifact: its content is skipped, and a wrong size for it is refused.
    const mine = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'acme', title: 'Mine', kind: 'html', files: [{ path: 'index.html', content: '<p>x</p>', encoding: 'utf8' }] });
    expect(err(await call(c, 'begin_upload', { artifact_id: mine.artifact.id, files: [{ path: 'index.html', sha256: sha('<p>x</p>'), size: 0 }] }))).toMatch(/this content is 8 bytes, not 0/);
    expect(json(await call(c, 'begin_upload', { artifact_id: mine.artifact.id, files: declare({ 'index.html': '<p>x</p>' }) })).missing).toEqual([]);
  });

  it('a publish marks the upload committed in its own transaction: later failures never reopen it; concurrent commits publish once', async () => {
    const mine = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'acme', title: 'T', kind: 'markdown', files: [{ path: 'index.md', content: '# a', encoding: 'utf8' }] });
    const m = { userId: 'm' };
    const begin = (body: string, key?: string) => beginUpload(ctx, m, { target: { mode: 'update', artifactId: mine.artifact.id, kind: 'markdown' }, request: { artifact_id: mine.artifact.id, body }, files: declare({ 'index.md': body }), idempotencyKey: key });
    const up = await begin('# b');
    await putUploadFile(ctx, m, { uploadId: up.uploadId, sha256: sha('# b'), bytes: new TextEncoder().encode('# b') });
    const claim = await claimUpload(ctx, m, up.uploadId);
    if ('done' in claim) throw new Error('unexpected');
    await updateArtifact(ctx, m, { artifactId: mine.artifact.id, files: claim.files, onCommit: commitHook(up.uploadId) });
    // Whatever fails after this point, the upload is committed and a repeat returns the result.
    expect(await isCommitted(ctx, up.uploadId)).toBe(true);
    expect(await claimUpload(ctx, m, up.uploadId)).toEqual({ done: { artifact_id: mine.artifact.id, version: 2 } });

    // A conflict (expected_version) happens before the commit: the upload reopens.
    const c = await connect(m);
    const u2 = json(await call(c, 'begin_upload', { artifact_id: mine.artifact.id, expected_version: 1, files: declare({ 'index.md': '# c' }) }));
    json(await call(c, 'upload_file', { upload_id: u2.upload_id, sha256: sha('# c'), content: Buffer.from('# c').toString('base64') }));
    expect(err(await call(c, 'commit_upload', { upload_id: u2.upload_id }))).toMatch(/at v2, not v1/);
    expect((await ctx.db.selectFrom('uploads').select('status').where('id', '=', u2.upload_id).executeTakeFirstOrThrow()).status).toBe('open');

    // Two commits at once: one publishes, the other is told it's in progress (or gets the same result).
    const u3 = json(await call(c, 'begin_upload', { artifact_id: mine.artifact.id, files: declare({ 'index.md': '# d' }) }));
    json(await call(c, 'upload_file', { upload_id: u3.upload_id, sha256: sha('# d'), content: Buffer.from('# d').toString('base64') }));
    const [r1, r2] = await Promise.all([call(c, 'commit_upload', { upload_id: u3.upload_id }), call(await connect(m), 'commit_upload', { upload_id: u3.upload_id })]);
    expect([r1, r2].filter((r) => !r.isError)).not.toHaveLength(0);
    for (const r of [r1, r2]) if (r.isError) expect(err(r)).toMatch(/being committed|committed by another/);
    expect((await ctx.db.selectFrom('versions').select('number').where('artifact_id', '=', mine.artifact.id).execute()).length).toBe(3);

    // A claim from a commit that died (10+ minutes old) is taken over.
    const u4 = json(await call(c, 'begin_upload', { artifact_id: mine.artifact.id, files: declare({ 'index.md': '# e' }) }));
    json(await call(c, 'upload_file', { upload_id: u4.upload_id, sha256: sha('# e'), content: Buffer.from('# e').toString('base64') }));
    await ctx.db.updateTable('uploads').set({ status: 'committing', claimed_at: new Date(Date.now() - 11 * 60_000).toISOString() }).where('id', '=', u4.upload_id).execute();
    expect(json(await call(c, 'commit_upload', { upload_id: u4.upload_id }))).toMatchObject({ version: 4 });
  });

  it('a concurrent burst of begins never ends with more than 20 open uploads', async () => {
    const m = { userId: 'm' };
    const r = await Promise.allSettled(Array.from({ length: 30 }, (_, i) => beginUpload(ctx, m, { target: { mode: 'publish', entityId: 'acme', kind: 'markdown' }, request: { i }, files: declare({ 'index.md': `# ${i}` }) })));
    expect(r.filter((x) => x.status === 'fulfilled').length).toBeLessThanOrEqual(20);
    expect(Number((await ctx.db.selectFrom('uploads').select((eb) => eb.fn.countAll<number>().as('n')).where('user_id', '=', 'm').executeTakeFirstOrThrow()).n)).toBeLessThanOrEqual(20);
  });

  it('caps open uploads per user and honours token narrowing', async () => {
    const m = { userId: 'm' };
    for (let i = 0; i < 20; i++) await beginUpload(ctx, m, { target: { mode: 'publish', entityId: 'acme', kind: 'markdown' }, request: { i }, files: declare({ 'index.md': `# ${i}` }) });
    await expect(beginUpload(ctx, m, { target: { mode: 'publish', entityId: 'acme', kind: 'markdown' }, request: { i: 99 }, files: declare({ 'index.md': '# x' }) })).rejects.toThrow(/20 unfinished uploads/);
    await seed(ctx.db).entity('else', 'm');
    await seed(ctx.db).member('else', 'm');
    const narrowed = await connect({ userId: 'm', tokenId: 't', tokenScope: 'write', tokenEntityId: 'acme' });
    expect(err(await call(narrowed, 'begin_upload', { entity: 'else', title: 'X', kind: 'markdown', files: declare({ 'index.md': 'x' }) }))).toMatch(/not found/);
  });

  it('GC keeps the blobs of open uploads past the 1 h grace, and drops uploads a day after they expire', async () => {
    const c = await connect({ userId: 'm' });
    const body = crypto.randomBytes(100);
    const b = json(await call(c, 'begin_upload', { entity: 'acme', title: 'G', kind: 'file', files: [{ path: 'g.bin', sha256: sha(body), size: 100 }] }));
    await put(b.upload_id, sha(body), body);
    const file = path.join(blobDir, sha(body).slice(0, 2), sha(body));
    const old = new Date(Date.now() - 3 * 3600_000);
    await fs.utimes(file, old, old);
    await runGc(ctx);
    expect(await ctx.blobs.has(sha(body))).toBe(true);
    await runGc(ctx, Date.now() + 3 * 86_400_000); // upload expired long ago: blob unprotected, row pruned
    expect(await ctx.blobs.has(sha(body))).toBe(false);
    expect(await ctx.db.selectFrom('uploads').select('id').execute()).toEqual([]);
  });
});

describe('ag publish / update --staged', () => {
  it('writes blobs at most 16 at a time, and a staged commit never re-writes what it read from the store', async () => {
    const real = ctx.blobs;
    let live = 0, peak = 0, puts = 0;
    const counting = { ...real, put: async (b: Uint8Array) => { puts++; peak = Math.max(peak, ++live); try { return await real.put(b); } finally { live--; } } };
    const c2 = { ...ctx, blobs: counting } as Ctx;
    const files = Array.from({ length: 60 }, (_, i) => ({ path: i ? `p${i}.html` : 'index.html', content: `<p>${i}</p>`, encoding: 'utf8' as const }));
    await publishArtifact(c2, { userId: 'm' }, { entityId: 'acme', title: 'Many', kind: 'html', files });
    expect(puts).toBe(60);
    expect(peak).toBeLessThanOrEqual(16);
    puts = 0;
    const m = { userId: 'm' };
    const up = await beginUpload(c2, m, { target: { mode: 'publish', entityId: 'acme', kind: 'markdown' }, request: { title: 'S' }, files: declare({ 'index.md': '# s' }) });
    await putUploadFile(c2, m, { uploadId: up.uploadId, sha256: sha('# s'), bytes: new TextEncoder().encode('# s') });
    expect(puts).toBe(1);
    const claim = await claimUpload(c2, m, up.uploadId);
    if ('done' in claim) throw new Error('unexpected');
    await publishArtifact(c2, m, { entityId: 'acme', title: 'S', kind: 'markdown', files: claim.files, onCommit: commitHook(up.uploadId) });
    expect(puts).toBe(1);
  });

  it('sends files one by one and skips what the server already has', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ag-staged-'));
    await fs.writeFile(path.join(dir, 'index.html'), '<h1>v1</h1>');
    await fs.writeFile(path.join(dir, 'big.png'), crypto.randomBytes(5000));
    let err = '';
    let out = '';
    const ag = (args: string[]) => {
      out = '';
      return main(args, {
        fetch: (url: string, init: RequestInit) => {
          const m = /\/api\/uploads\/([^/]+)\/files\/([0-9a-f]{64})$/.exec(new URL(url).pathname);
          return m ? handleUploadPut(ctx, new Request(url, init), decodeURIComponent(m[1]), m[2]) : handleMcp(ctx, new Request(url, init));
        },
        env: { AG_URL: 'http://localhost:3000', AG_TOKEN: token }, stdout: (s: string) => { out += s; }, stderr: (s: string) => { err += s; }, readConfig: async () => ({}),
      } as never);
    };
    expect(await ag(['publish', dir, '--entity', 'acme', '--title', 'S', '--staged'])).toBe(0);
    expect(err).toContain('sent 2 of 2');
    const { artifact_id } = JSON.parse(out);
    await fs.writeFile(path.join(dir, 'index.html'), '<h1>v2</h1>');
    err = '';
    expect(await ag(['update', artifact_id, dir, '--staged', '-m', 'v2'])).toBe(0);
    expect(err).toContain('sent 1 of 2');
    expect(JSON.parse(out)).toMatchObject({ version: 2 });
    // A single Markdown file to a markdown artifact lands at index.md.
    const md = path.join(dir, 'notes.md');
    await fs.writeFile(md, '# notes');
    expect(await ag(['publish', md, '--entity', 'acme', '--title', 'N', '--staged'])).toBe(0);
    const nid = JSON.parse(out).artifact_id;
    await fs.writeFile(md, '# notes 2');
    expect(await ag(['update', nid, md, '--staged'])).toBe(0);
    expect(new TextDecoder().decode((await readArtifactFile(ctx, { userId: 'm' }, { artifactId: nid, path: 'index.md' })).bytes)).toBe('# notes 2');
    await fs.rm(dir, { recursive: true, force: true });
  });
});

describe('partial update (daily reports)', () => {
  const read = async (artifactId: string, p: string) => new TextDecoder().decode((await readArtifactFile(ctx, { userId: 'm' }, { artifactId, path: p })).bytes);
  const paths = async (artifactId: string) => (await ctx.db.selectFrom('version_files as f').innerJoin('artifacts as a', 'a.current_version_id', 'f.version_id')
    .select('f.path').where('a.id', '=', artifactId).orderBy('f.path').execute()).map((r) => r.path);
  const report = async () => (await publishArtifact(ctx, { userId: 'm' }, { entityId: 'acme', title: 'Daily', kind: 'html', files: [
    { path: 'index.html', content: '<script>fetch("data.json")</script>', encoding: 'utf8' },
    { path: 'data.json', content: '{"day":1}', encoding: 'utf8' },
    { path: 'old.css', content: 'x', encoding: 'utf8' },
  ] })).artifact.id;

  it('MCP update_artifact and staged begin_upload take partial + remove', async () => {
    const id = await report();
    const c = await connect({ userId: 'm', tokenId: 'x', tokenScope: 'write' });
    const day2 = { path: 'data.json', content: Buffer.from('{"day":2}').toString('base64'), encoding: 'base64' };
    expect(json(await call(c, 'update_artifact', { artifact_id: id, files: [day2], partial: true }))).toMatchObject({ version: 2 });
    expect(await paths(id)).toEqual(['data.json', 'index.html', 'old.css']);
    expect(await read(id, 'data.json')).toBe('{"day":2}');
    expect(json(await call(c, 'update_artifact', { artifact_id: id, partial: true, remove: ['old.css'] }))).toMatchObject({ version: 3 });
    expect(await paths(id)).toEqual(['data.json', 'index.html']);
    expect(err(await call(c, 'update_artifact', { artifact_id: id, files: [day2], remove: ['data.json'] }))).toMatch(/remove needs partial/);

    // Staged: only data.json is declared; the entry-file rule is checked on the merged version at commit.
    const day3 = '{"day":3}';
    const b = json(await call(c, 'begin_upload', { artifact_id: id, partial: true, files: declare({ 'data.json': day3 }) }));
    expect(b.missing.map((m: { path: string }) => m.path)).toEqual(['data.json']);
    expect((await put(b.upload_id, sha(day3), day3)).status).toBe(200);
    expect(json(await call(c, 'commit_upload', { upload_id: b.upload_id }))).toMatchObject({ version: 4 });
    expect(await paths(id)).toEqual(['data.json', 'index.html']);
    expect(await read(id, 'data.json')).toBe(day3);
    expect(err(await call(c, 'begin_upload', { artifact_id: id, files: declare({ 'data.json': day3 }) }))).toMatch(/needs an index.html/);
    expect(err(await call(c, 'begin_upload', { entity: 'acme', title: 'T', kind: 'html', partial: true, files: declare({ 'index.html': 'x' }) }))).toMatch(/need artifact_id/);
  });

  it('ag update --partial sends one file under its own name; --remove alone drops paths', async () => {
    const id = await report();
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ag-partial-'));
    let out = '';
    let errOut = '';
    const ag = (args: string[]) => {
      out = '';
      errOut = '';
      return main(args, {
        fetch: (url: string, init: RequestInit) => {
          const m = /\/api\/uploads\/([^/]+)\/files\/([0-9a-f]{64})$/.exec(new URL(url).pathname);
          return m ? handleUploadPut(ctx, new Request(url, init), decodeURIComponent(m[1]), m[2]) : handleMcp(ctx, new Request(url, init));
        },
        env: { AG_URL: 'http://localhost:3000', AG_TOKEN: token }, stdout: (s: string) => { out += s; }, stderr: (s: string) => { errOut += s; }, readConfig: async () => ({}),
      } as never);
    };
    const data = path.join(dir, 'data.json');
    await fs.writeFile(data, '{"day":2}');
    expect(await ag(['update', id, data, '--partial'])).toBe(0);
    expect(JSON.parse(out)).toMatchObject({ version: 2 });
    await fs.writeFile(data, '{"day":3}');
    expect(await ag(['update', id, data, '--partial', '--staged'])).toBe(0);
    expect(JSON.parse(out)).toMatchObject({ version: 3 });
    expect(await read(id, 'data.json')).toBe('{"day":3}');
    // A single .html with --partial is that path, not the entry page.
    const extra = path.join(dir, 'extra.html');
    await fs.writeFile(extra, '<p>extra</p>');
    expect(await ag(['update', id, extra, '--partial', '--remove', 'old.css'])).toBe(0);
    expect(await paths(id)).toEqual(['data.json', 'extra.html', 'index.html']);
    expect(await ag(['update', id, '--partial', '--remove', 'extra.html'])).toBe(0);
    expect(await paths(id)).toEqual(['data.json', 'index.html']);
    expect(await ag(['update', id, '--remove', 'data.json'])).toBe(2);
    expect(errOut).toMatch(/--remove needs --partial/);
    expect(await ag(['update', id])).toBe(2); // full update still needs a file or dir
    await fs.rm(dir, { recursive: true, force: true });
  });
});
