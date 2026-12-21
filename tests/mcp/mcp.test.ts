import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Ctx, Actor } from '@/domain/ctx';
import { buildMcpServer } from '@/mcp/server';
import { handleMcp, MAX_BIG_POSTS_PER_USER } from '@/mcp/http';
import { createApiToken } from '@/auth/tokens';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  await s.user('m');
  await s.user('stranger');
  await s.entity('acme', 'm');
  await s.member('acme', 'm');
});
afterEach(async () => cleanup());

async function connect(actor: Actor) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildMcpServer(ctx, actor).connect(a);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(b);
  return client;
}

type Res = { isError?: boolean; structuredContent?: unknown; content: { type: string; text: string }[] };
const call = async (c: Client, name: string, args: object) => (await c.callTool({ name, arguments: args as Record<string, unknown> })) as Res;
const json = (r: Res) => JSON.parse(r.content[0].text);

describe('mcp tools', () => {
  it('lists the fixed tool set', async () => {
    const c = await connect({ userId: 'm' });
    const names = (await c.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(['add_comment', 'archive_project', 'begin_upload', 'capabilities', 'claim_dispatch', 'commit_upload', 'complete_dispatch', 'create_folder', 'create_project', 'delete_artifact', 'delete_comment', 'delete_folder', 'diff_versions', 'edit_comment', 'get_artifact', 'get_comment', 'list_artifacts', 'list_comments', 'list_dispatches', 'list_entities', 'list_folders', 'list_projects', 'list_versions', 'move_artifact', 'publish_artifact', 'read_artifact_file', 'rename_folder', 'rename_project', 'reply_comment', 'resolve_comment', 'resolve_comments', 'restore_version', 'search', 'set_tags', 'unarchive_project', 'update_artifact', 'upload_file']);
  });

  it('publish then get roundtrip (auto-creates project)', async () => {
    const c = await connect({ userId: 'm' });
    const pub = await call(c, 'publish_artifact', { entity: 'acme', project: 'roadmap', title: 'Q4 Plan', kind: 'html', content: '<h1>Q4</h1>' });
    expect(pub.isError).toBeFalsy();
    const out = json(pub);
    expect(out).toMatchObject({ version: 1, entity: 'acme', project: 'roadmap' });
    expect(out.url).toBe('http://localhost:3000/e/acme/a/q4-plan');

    const got = json(await call(c, 'get_artifact', { artifact_id: out.artifact_id }));
    expect(got.title).toBe('Q4 Plan');
    expect(got.url).toBe('http://localhost:3000/e/acme/a/q4-plan');
    expect(got.entry_text).toBe('<h1>Q4</h1>');
    expect(json(await call(c, 'list_projects', { entity: 'acme' })).map((p: { slug: string }) => p.slug)).toEqual(['roadmap']);
    expect(json(await call(c, 'list_entities', {})).map((e: { slug: string }) => e.slug)).toEqual(['acme']);
    expect(json(await call(c, 'list_artifacts', { entity: 'acme', project: 'roadmap' }))).toHaveLength(1);
  });

  it('replies stay small: compact JSON, file reads cut at 200 KB (UTF-8 safe) with offset, lists paged with a note', async () => {
    const c = await connect({ userId: 'm' });
    const big = 'é'.repeat(150 * 1024); // 300 KB of 2-byte characters
    const pub = json(await call(c, 'publish_artifact', { entity: 'acme', title: 'Big', kind: 'markdown', content: big }));
    const raw = await call(c, 'get_artifact', { artifact_id: pub.artifact_id });
    expect(raw.content[0].text).not.toMatch(/\n {2}"/); // not pretty-printed
    const got = json(raw);
    expect(got.entry_truncated).toBe(true);
    expect(Buffer.byteLength(got.entry_text)).toBeLessThanOrEqual(200 * 1024);
    expect(got.entry_text).toBe('é'.repeat(got.entry_text.length)); // no broken character at the cut

    let text = '';
    let r = json(await call(c, 'read_artifact_file', { artifact_id: pub.artifact_id, path: 'index.md', max_bytes: 100_001 }));
    expect(r).toMatchObject({ size: 300 * 1024, truncated: true, next_offset: 100_000 }); // cut back to a character boundary
    text += r.content;
    while (r.truncated) {
      r = json(await call(c, 'read_artifact_file', { artifact_id: pub.artifact_id, path: 'index.md', offset: r.next_offset, max_bytes: 100_001 }));
      text += r.content;
    }
    expect(text).toBe(big);
    expect((await call(c, 'read_artifact_file', { artifact_id: pub.artifact_id, path: 'index.md', offset: 1 })).content[0].text).toMatch(/inside a character/);

    // A binary entry is listed, never loaded into entry_text.
    const png = json(await call(c, 'publish_artifact', { entity: 'acme', title: 'Pic', kind: 'file', files: [{ path: 'a.png', content: Buffer.alloc(300_000, 7).toString('base64'), encoding: 'base64' }] }));
    expect(json(await call(c, 'get_artifact', { artifact_id: png.artifact_id }))).toMatchObject({ entry_text: null, files: [{ path: 'a.png', size: 300_000 }] });
    const bin = json(await call(c, 'read_artifact_file', { artifact_id: png.artifact_id, path: 'a.png' }));
    expect(bin).toMatchObject({ encoding: 'base64', truncated: true, next_offset: 200 * 1024 });
    expect(Buffer.from(bin.content, 'base64').byteLength).toBe(200 * 1024);

    for (let i = 0; i < 3; i++) await call(c, 'publish_artifact', { entity: 'acme', title: `N${i}`, kind: 'markdown', content: '# n' });
    const first = await call(c, 'list_artifacts', { entity: 'acme', limit: 2 });
    expect(json(first)).toHaveLength(2);
    expect(first.content[1].text).toBe('More results: call again with offset 2.');
    const last = await call(c, 'list_artifacts', { entity: 'acme', limit: 2, offset: 4 });
    expect(json(last)).toHaveLength(1);
    expect(last.content.slice(1).map((b) => b.text).join('')).not.toMatch(/More results/);
  });

  it('folders: publish into a path (created), list, move, rename, delete; folder-only callers address by slug', async () => {
    const c = await connect({ userId: 'm' });
    const pub = json(await call(c, 'publish_artifact', { entity: 'acme', project: 'docs', folder: 'Reports/2026', title: 'Q1', kind: 'markdown', content: '# q1' }));
    expect(pub).toMatchObject({ project: 'docs', folder: 'reports/2026' });
    expect(json(await call(c, 'get_artifact', { artifact_id: pub.artifact_id })).folder).toBe('reports/2026');
    expect(json(await call(c, 'list_folders', { entity: 'acme', project: 'docs' })).map((f: { path: string; role: string }) => [f.path, f.role]))
      .toEqual([['reports', 'owner'], ['reports/2026', 'owner']]);
    expect(json(await call(c, 'list_artifacts', { entity: 'acme', project: 'docs', folder: 'reports' }))).toEqual([]);
    expect(json(await call(c, 'list_artifacts', { entity: 'acme', project: 'docs', folder: 'reports/2026' })).map((a: { folder: string }) => a.folder)).toEqual(['reports/2026']);
    expect(json(await call(c, 'move_artifact', { artifact_id: pub.artifact_id, entity: 'acme', project: 'docs', folder: 'reports' }))).toMatchObject({ folder: 'reports' });
    expect(json(await call(c, 'create_folder', { entity: 'acme', project: 'docs', name: 'Drafts' }))).toMatchObject({ folder: 'drafts', url: 'http://localhost:3000/e/acme/f/drafts' });
    expect((await call(c, 'create_folder', { entity: 'acme', project: 'docs', parent: 'reports/2026', name: 'too deep' })).content[0].text).toMatch(/two levels/);
    expect(json(await call(c, 'rename_folder', { entity: 'acme', project: 'docs', folder: 'reports', name: 'Annual reports' }))).toEqual({ folder: 'reports', name: 'Annual reports' });

    // Someone shared on the subfolder only: addresses it by slug, never sees the project or the parent.
    await seed(ctx.db).share('folder', (await ctx.db.selectFrom('folders').select('id').where('slug', '=', '2026').executeTakeFirstOrThrow()).id, 'stranger', 'editor');
    const s = await connect({ userId: 'stranger' });
    expect(json(await call(s, 'list_folders', { entity: 'acme' })).map((f: { path: string }) => f.path)).toEqual(['2026']);
    const theirs = json(await call(s, 'publish_artifact', { entity: 'acme', folder: '2026', title: 'Mine', kind: 'markdown', content: '# m' }));
    expect(theirs).toMatchObject({ project: null, folder: '2026' });
    expect((await call(s, 'list_folders', { entity: 'acme', project: 'docs' })).isError).toBe(true);

    expect(json(await call(c, 'delete_folder', { entity: 'acme', project: 'docs', folder: 'reports' }))).toEqual({ deleted: true, artifacts: 2, folders: 2, restorable_days: 30 });
    expect((await call(c, 'get_artifact', { artifact_id: pub.artifact_id })).isError).toBe(true);
    // Out of projects altogether.
    const loose = json(await call(c, 'publish_artifact', { entity: 'acme', project: 'docs', folder: 'drafts', title: 'L', kind: 'markdown', content: '# l' }));
    expect(json(await call(c, 'move_artifact', { artifact_id: loose.artifact_id, no_project: true }))).toMatchObject({ folder: null });
  });

  it('publish with a tag list that would be refused publishes nothing', async () => {
    const c = await connect({ userId: 'm' });
    const tooMany = Array.from({ length: 21 }, (_, i) => `t${i}`);
    const r = await call(c, 'publish_artifact', { entity: 'acme', title: 'Tagged', kind: 'markdown', content: '# x', tags: tooMany });
    expect(r.isError).toBe(true);
    expect(await ctx.db.selectFrom('artifacts').select('id').where('title', '=', 'Tagged').execute()).toEqual([]);
  });

  it('publishes a single file of any type as kind "file"; content is refused for it', async () => {
    const c = await connect({ userId: 'm' });
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
    const pub = json(await call(c, 'publish_artifact', { entity: 'acme', title: 'Shot', kind: 'file', files: [{ path: 'shot.png', content: png, encoding: 'base64' }] }));
    const got = json(await call(c, 'get_artifact', { artifact_id: pub.artifact_id }));
    expect(got).toMatchObject({ kind: 'file', files: [{ path: 'shot.png', content_type: 'image/png', size: 4 }], entry_text: null });
    const bad = await call(c, 'publish_artifact', { entity: 'acme', title: 'Bad', kind: 'file', content: 'x' });
    expect(bad.isError).toBe(true);
    expect(bad.content[0].text).toMatch(/file artifact takes files/);
    // Updating the image with text content: the text gets its own name (and type), never the old .png name.
    json(await call(c, 'update_artifact', { artifact_id: pub.artifact_id, content: '# notes', path: 'notes.md' }));
    const v2 = json(await call(c, 'get_artifact', { artifact_id: pub.artifact_id }));
    expect(v2).toMatchObject({ version: 2, files: [{ path: 'notes.md', content_type: 'text/markdown; charset=utf-8' }], entry_text: '# notes' });
  });

  it('diff_versions, delete_artifact, create_project, capabilities', async () => {
    const c = await connect({ userId: 'm' });
    const { artifact_id } = json(await call(c, 'publish_artifact', { entity: 'acme', title: 'Diffed', kind: 'markdown', content: '# one\nsame' }));
    await call(c, 'update_artifact', { artifact_id, content: '# two\nsame' });
    const d = json(await call(c, 'diff_versions', { artifact_id, from: 1 }));
    expect(d).toMatchObject({ from: 1, to: 2, truncated: false, files: [{ path: 'index.md', status: 'changed', kind: 'text' }] });
    expect(d.files[0].diff).toContain('-# one');
    expect(d.files[0].diff).toContain('+# two');

    const p = json(await call(c, 'create_project', { entity: 'acme', name: 'Launch Plan' }));
    expect(p).toMatchObject({ project: 'launch-plan', name: 'Launch Plan', url: 'http://localhost:3000/e/acme/p/launch-plan' });

    const caps = json(await call(c, 'capabilities', {}));
    expect(caps.tools).toEqual(['comments', 'feedback_dispatch', 'tags', 'search', 'version_diff', 'expected_version', 'partial_update', 'staged_upload', 'paged_lists', 'folders', 'partial_reads']);
    expect((c.getServerVersion() as { version: string }).version).toBe((await import('../../package.json')).default.version);
    expect(caps).toMatchObject({ max_upload_bytes: ctx.config.maxUploadBytes, rate_limits: { publishes_per_minute_per_user: 30 } });
    expect(Object.keys(caps.kinds)).toEqual(['html', 'markdown', 'file']);
    expect(caps.tools).toContain('version_diff');

    expect(json(await call(c, 'delete_artifact', { artifact_id }))).toEqual({ artifact_id, deleted: true, restorable_days: 30 });
    expect((await call(c, 'get_artifact', { artifact_id })).isError).toBe(true);
  });

  it('read tokens and outsiders are refused by the new write tools (no existence leak for outsiders)', async () => {
    const c = await connect({ userId: 'm' });
    const { artifact_id } = json(await call(c, 'publish_artifact', { entity: 'acme', title: 'Guarded', kind: 'markdown', content: '# g' }));
    const { comment_id } = json(await call(c, 'add_comment', { artifact_id, body: 'mine' }));
    const ro = await connect({ userId: 'm', tokenId: 't', tokenScope: 'read' });
    for (const [tool, args] of [['delete_artifact', { artifact_id }], ['edit_comment', { comment_id, body: 'x' }], ['delete_comment', { comment_id }], ['create_project', { entity: 'acme', name: 'Nope' }]] as const) {
      const r = await call(ro, tool, args);
      expect(r.isError, tool).toBe(true);
      expect(r.content[0].text, tool).toMatch(/^forbidden:/);
    }
    const narrowed = await connect({ userId: 'm', tokenId: 't2', tokenScope: 'write', tokenProjectId: 'some-project' });
    expect((await call(narrowed, 'create_project', { entity: 'acme', name: 'Nope' })).isError).toBe(true);
    const outsider = await connect({ userId: 'stranger' });
    for (const [tool, args] of [['delete_artifact', { artifact_id }], ['get_comment', { comment_id }], ['diff_versions', { artifact_id, from: 1 }]] as const) {
      expect((await call(outsider, tool, args)).content[0].text, tool).toMatch(/^not_found:/);
    }
  });

  it('a diff past the size cap flags the files it had to cut', async () => {
    const c = await connect({ userId: 'm' });
    // Every 5th line differs: a real line diff (not "too different"), far above the 200 000-character cap in total.
    const big = (ch: string) => Array.from({ length: 6000 }, (_, i) => `${i % 5 === 0 ? ch : 'same'} line ${i} ${'x'.repeat(60)}`).join('\n');
    const files = (ch: string) => [{ path: 'index.html', content: `<p>${ch}</p>`, encoding: 'utf8' }, ...['a', 'b'].map((n) => ({ path: `${n}.txt`, content: big(ch + n), encoding: 'utf8' }))];
    const { artifact_id } = json(await call(c, 'publish_artifact', { entity: 'acme', title: 'Big', kind: 'html', files: files('1') }));
    await call(c, 'update_artifact', { artifact_id, files: files('2') });
    const d = json(await call(c, 'diff_versions', { artifact_id, from: 1 }));
    expect(d.truncated).toBe(true);
    const cut = d.files.filter((f: { diff_truncated?: boolean }) => f.diff_truncated);
    expect(cut.length).toBeGreaterThan(0);
    expect(d.files.reduce((n: number, f: { diff?: string }) => n + (f.diff?.length ?? 0), 0)).toBeLessThanOrEqual(200_000);
  });

  it('get_comment (by root or reply id), edit_comment, delete_comment', async () => {
    const c = await connect({ userId: 'm' });
    const { artifact_id } = json(await call(c, 'publish_artifact', { entity: 'acme', title: 'Talk', kind: 'markdown', content: '# t' }));
    const { comment_id } = json(await call(c, 'add_comment', { artifact_id, body: 'first' }));
    const reply = json(await call(c, 'reply_comment', { comment_id, body: 'second' }));
    expect(json(await call(c, 'get_comment', { comment_id: reply.comment_id }))).toMatchObject({ comment_id, body: 'first', replies: [{ body: 'second' }] });
    await call(c, 'edit_comment', { comment_id, body: 'first, edited' });
    await call(c, 'delete_comment', { comment_id: reply.comment_id });
    expect(json(await call(c, 'get_comment', { comment_id }))).toMatchObject({ body: 'first, edited', replies: [] });
    const stranger = await connect({ userId: 'nobody' });
    expect((await call(stranger, 'get_comment', { comment_id })).isError).toBe(true); // no access = not found
  });

  it('update returns version 2; read_artifact_file reads old version', async () => {
    const c = await connect({ userId: 'm' });
    const { artifact_id } = json(await call(c, 'publish_artifact', { entity: 'acme', title: 'Notes', kind: 'markdown', content: '# one' }));
    const upd = json(await call(c, 'update_artifact', { artifact_id, content: '# two', message: 'edit' }));
    expect(upd.version).toBe(2);
    const old = json(await call(c, 'read_artifact_file', { artifact_id, version: 1, path: 'index.md' }));
    expect(old).toMatchObject({ encoding: 'utf8', content: '# one' });
  });

  it('list_versions, restore_version and expected_version', async () => {
    const c = await connect({ userId: 'm' });
    const { artifact_id } = json(await call(c, 'publish_artifact', { entity: 'acme', title: 'Notes', kind: 'markdown', content: '# one' }));
    await call(c, 'update_artifact', { artifact_id, content: '# two', expected_version: 1 });
    const stale = await call(c, 'update_artifact', { artifact_id, content: '# three', expected_version: 1 });
    expect(stale.isError).toBe(true);
    expect(stale.content[0].text).toBe('conflict: artifact is at v2, not v1');
    const r = json(await call(c, 'restore_version', { artifact_id, version: 1, expected_version: 2 }));
    expect(r).toMatchObject({ artifact_id, version: 3, url: 'http://localhost:3000/e/acme/a/notes' });
    const list = json(await call(c, 'list_versions', { artifact_id }));
    expect(list.map((v: { version: number; message: string | null }) => [v.version, v.message])).toEqual([[3, 'Restored from v1'], [2, null], [1, null]]);
    expect(list[0]).toMatchObject({ files: 1, author: expect.any(String), created_at: expect.any(String) });
    expect(json(await call(c, 'get_artifact', { artifact_id })).entry_text).toBe('# one');
  });

  it('rename_project, archive_project hides it from list_projects and refuses new work, unarchive_project', async () => {
    const c = await connect({ userId: 'm' });
    await call(c, 'publish_artifact', { entity: 'acme', project: 'roadmap', title: 'Plan', kind: 'markdown', content: '# p' });
    expect(json(await call(c, 'rename_project', { entity: 'acme', project: 'roadmap', name: 'Roadmap 2027' }))).toEqual({ project: 'roadmap', name: 'Roadmap 2027' });
    expect(json(await call(c, 'archive_project', { entity: 'acme', project: 'roadmap' }))).toEqual({ project: 'roadmap', archived: true });
    expect(json(await call(c, 'list_projects', { entity: 'acme' }))).toEqual([]);
    expect(json(await call(c, 'list_projects', { entity: 'acme', include_archived: true }))).toEqual([{ slug: 'roadmap', name: 'Roadmap 2027', tags: [], archived: true }]);
    const refused = await call(c, 'publish_artifact', { entity: 'acme', project: 'roadmap', title: 'More', kind: 'markdown', content: '# m' });
    expect(refused.content[0].text).toBe('conflict: project is archived');
    expect(json(await call(c, 'unarchive_project', { entity: 'acme', project: 'roadmap' }))).toEqual({ project: 'roadmap', archived: false });
    expect(json(await call(c, 'list_projects', { entity: 'acme' })).map((p: { slug: string }) => p.slug)).toEqual(['roadmap']);
    expect((await call(c, 'rename_project', { entity: 'acme', project: 'nope', name: 'x' })).isError).toBe(true);
  });

  it('content and files both given → error', async () => {
    const c = await connect({ userId: 'm' });
    const r = await call(c, 'publish_artifact', { entity: 'acme', title: 'x', kind: 'html', content: 'a', files: [{ path: 'index.html', content: 'b' }] });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/exactly one of content or files/);
  });

  it('read-scope token publish → Forbidden error', async () => {
    const c = await connect({ userId: 'm', tokenId: 't', tokenScope: 'read' });
    const r = await call(c, 'publish_artifact', { entity: 'acme', title: 'x', kind: 'html', content: 'a' });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/^forbidden:/);
  });

  it('stranger sees no entity (not_found, no leak)', async () => {
    const c = await connect({ userId: 'stranger' });
    const r = await call(c, 'list_projects', { entity: 'acme' });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toBe('not_found: entity not found');
  });

  it('search searches title + content, puts title matches first, and hides inaccessible entities', async () => {
    const c = await connect({ userId: 'm' });
    await call(c, 'publish_artifact', { entity: 'acme', title: 'Telemetry Spec', kind: 'markdown', content: 'Metrics overview' });
    await call(c, 'publish_artifact', { entity: 'acme', project: 'ops', title: 'Alerting Runbook', kind: 'markdown', content: 'Inspect telemetry ingestion latency here.' });

    const hits = json(await call(c, 'search', { query: 'telemetry', entity: 'acme' }));
    expect(hits.map((h: { title: string; match: string }) => [h.title, h.match])).toEqual([
      ['Telemetry Spec', 'title'],
      ['Alerting Runbook', 'content'],
    ]);
    expect(hits[1].snippet).toContain('telemetry ingestion');

    const stranger = await connect({ userId: 'stranger' });
    const denied = await call(stranger, 'search', { query: 'telemetry', entity: 'acme' });
    expect(denied.isError).toBe(true);
    expect(denied.content[0].text).toBe('not_found: entity not found');
  });
});

describe('tag tools', () => {
  it('publish with tags, set_tags, and filter lists by tags', async () => {
    const c = await connect({ userId: 'm' });
    const a = json(await call(c, 'publish_artifact', { entity: 'acme', project: 'web', title: 'Hero', kind: 'html', content: 'x', tags: ['UX', 'q4'] }));
    expect(a.tags).toEqual(['q4', 'UX']);
    json(await call(c, 'publish_artifact', { entity: 'acme', project: 'web', title: 'Copy', kind: 'html', content: 'y', tags: ['copy'] }));
    const projects = json(await call(c, 'set_tags', { target_type: 'project', entity: 'acme', target: 'web', tags: ['site'] }));
    expect(projects).toEqual({ tags: ['site'] });
    expect(json(await call(c, 'list_projects', { entity: 'acme', tags: ['site'] }))).toEqual([{ slug: 'web', name: 'web', tags: ['site'], archived: false }]);
    expect(json(await call(c, 'list_projects', { entity: 'acme', tags: ['nope'] }))).toEqual([]);
    const ux = json(await call(c, 'list_artifacts', { entity: 'acme', project: 'web', tags: ['ux'] }));
    expect(ux.map((r: { title: string; tags: string[] }) => [r.title, r.tags])).toEqual([['Hero', ['q4', 'UX']]]);
    const any = json(await call(c, 'list_artifacts', { entity: 'acme', project: 'web', tags: ['ux', 'copy'], match: 'any' }));
    expect(any).toHaveLength(2);
    const set = json(await call(c, 'set_tags', { target_type: 'artifact', target: a.artifact_id, tags: [] }));
    expect(set).toEqual({ tags: [] });
  });
});

describe('comment tools', () => {
  it('pins a comment to a point/region of an image', async () => {
    const c = await connect({ userId: 'm' });
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
    const { artifact_id } = json(await call(c, 'publish_artifact', { entity: 'acme', title: 'Shot', kind: 'file', files: [{ path: 'shot.png', content: png, encoding: 'base64' }] }));
    json(await call(c, 'add_comment', { artifact_id, body: 'this', anchor: { file: 'shot.png', region: { x: 0.25, y: 0.5, w: 0.1, h: 0.1 } } }));
    expect(json(await call(c, 'list_comments', { artifact_id }))).toEqual([expect.objectContaining({ anchor: { file: 'shot.png', region: { x: 0.25, y: 0.5, w: 0.1, h: 0.1 } }, anchor_found: true })]);
    const both = await call(c, 'add_comment', { artifact_id, body: 'x', anchor: { file: 'shot.png', quote: 'q', region: { x: 0, y: 0, w: 0, h: 0 } } });
    expect(JSON.stringify(both)).toMatch(/either a quote or a region/);
    // Text anchors keep dropping unknown keys, as before regions existed.
    const md = json(await call(c, 'publish_artifact', { entity: 'acme', title: 'Doc', kind: 'markdown', content: 'Ship Friday' }));
    json(await call(c, 'add_comment', { artifact_id: md.artifact_id, body: 'x', anchor: { file: 'index.md', quote: 'Friday', line: 3 } }));
  });

  it('add, list, reply, resolve round trip', async () => {
    const c = await connect({ userId: 'm' });
    const { artifact_id } = json(await call(c, 'publish_artifact', { entity: 'acme', title: 'Doc', kind: 'markdown', content: '# Plan\n\nShip it on Friday' }));
    const added = json(await call(c, 'add_comment', { artifact_id, body: 'Friday is a holiday', anchor: { file: 'index.md', quote: 'Friday' } }));
    expect(added.comment_id).toBeTruthy();
    json(await call(c, 'reply_comment', { comment_id: added.comment_id, body: 'Moved to Thursday' }));
    let threads = json(await call(c, 'list_comments', { artifact_id }));
    expect(threads).toEqual([expect.objectContaining({
      comment_id: added.comment_id, body: 'Friday is a holiday', author: 'm', resolved: false, on_version: 1, anchor_found: true,
      anchor: { file: 'index.md', quote: 'Friday' },
      replies: [expect.objectContaining({ body: 'Moved to Thursday', author: 'm' })],
    })]);
    json(await call(c, 'resolve_comment', { comment_id: added.comment_id }));
    threads = json(await call(c, 'list_comments', { artifact_id, unresolved_only: true }));
    expect(threads).toEqual([]);
    json(await call(c, 'resolve_comment', { comment_id: added.comment_id, resolved: false }));
    expect(json(await call(c, 'list_comments', { artifact_id, unresolved_only: true }))).toHaveLength(1);
  });

  it('read-scoped token can list but not comment', async () => {
    const c = await connect({ userId: 'm' });
    const { artifact_id } = json(await call(c, 'publish_artifact', { entity: 'acme', title: 'Doc', kind: 'markdown', content: 'x' }));
    const ro = await connect({ userId: 'm', tokenId: 't', tokenScope: 'read' });
    expect(json(await call(ro, 'list_comments', { artifact_id }))).toEqual([]);
    const r = await call(ro, 'add_comment', { artifact_id, body: 'nope' });
    expect(r.content[0].text).toMatch(/^forbidden:/);
  });
});

describe('dispatch tools', () => {
  it('lists queued feedback, claims it atomically with threads, and completes it', async () => {
    const { enqueueDispatch } = await import('@/domain/dispatch');
    const c = await connect({ userId: 'm' });
    const { artifact_id } = json(await call(c, 'publish_artifact', { entity: 'acme', project: 'web', title: 'Draft', kind: 'markdown', content: '# Draft\n\nNeeds clarity' }));
    const { comment_id } = json(await call(c, 'add_comment', { artifact_id, body: 'Clarify heading', anchor: { file: 'index.md', quote: 'Draft' } }));
    const queued = await enqueueDispatch(ctx, { userId: 'm' }, { artifactId: artifact_id, commentId: comment_id, note: 'High priority' });

    const got = json(await call(c, 'get_artifact', { artifact_id }));
    expect(got.pending_dispatches).toBe(1);
    const comments = json(await call(c, 'list_comments', { artifact_id }));
    expect(comments[0]).toMatchObject({ comment_id, dispatch_id: queued.id, dispatch_status: 'queued' });

    const inbox = json(await call(c, 'list_dispatches', { entity: 'acme', project: 'web' }));
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ dispatch_id: queued.id, status: 'queued', note: 'High priority', url: 'http://localhost:3000/e/acme/a/draft' });

    const claimed = json(await call(c, 'claim_dispatch', { entity: 'acme', lease_seconds: 180 }));
    expect(claimed.claimed).toBe(true);
    expect(claimed.dispatch).toMatchObject({ dispatch_id: queued.id, status: 'claimed' });
    expect(claimed.threads.map((t: { comment_id: string }) => t.comment_id)).toEqual([comment_id]);

    const emptyPop = json(await call(c, 'claim_dispatch', { entity: 'acme' }));
    expect(emptyPop).toEqual({ claimed: false, dispatch: null, threads: [] });

    const upd = json(await call(c, 'update_artifact', { artifact_id, content: '# Clearer Draft', message: 'Clarified' }));
    const done = json(await call(c, 'complete_dispatch', { dispatch_id: queued.id, summary: 'Clarified heading', resolved_version: upd.version }));
    expect(done).toMatchObject({ dispatch_id: queued.id, status: 'done', resolved_version: 2 });
    expect(json(await call(c, 'get_artifact', { artifact_id })).pending_dispatches).toBe(0);

    const missingEntity = await call(c, 'list_dispatches', { project: 'web' });
    expect(missingEntity.isError).toBe(true);
    expect(missingEntity.content[0].text).toMatch(/^invalid_input:/);
  });
});

describe('review fixes', () => {
  it('project names are slugified on lookup: repeated publish to "My Project" reuses one project', async () => {
    const c = await connect({ userId: 'm' });
    const a = json(await call(c, 'publish_artifact', { entity: 'acme', project: 'My Project', title: 'one', kind: 'html', content: '1' }));
    const b = json(await call(c, 'publish_artifact', { entity: 'acme', project: 'My Project', title: 'two', kind: 'html', content: '2' }));
    expect(a.project).toBe('my-project');
    expect(b.project).toBe('my-project');
    expect(json(await call(c, 'list_projects', { entity: 'acme' })).map((p: { slug: string }) => p.slug)).toEqual(['my-project']);
    expect(json(await call(c, 'list_artifacts', { entity: 'acme', project: 'My Project' }))).toHaveLength(2);
  });

  it('failed publish to a new project creates no project', async () => {
    const c = await connect({ userId: 'm' });
    const r = await call(c, 'publish_artifact', { entity: 'acme', project: 'fresh', title: 'x', kind: 'html', files: [{ path: '../x.html', content: 'x' }] });
    expect(r.content[0].text).toMatch(/^invalid_input:/);
    const r2 = await call(c, 'publish_artifact', { entity: 'acme', project: 'fresh2', title: '   ', kind: 'html', content: 'x' });
    expect(r2.content[0].text).toMatch(/^invalid_input:/);
    expect(json(await call(c, 'list_projects', { entity: 'acme' }))).toEqual([]);
  });

  it('guest cannot tell existing hidden project from missing one', async () => {
    const s = seed(ctx.db);
    await s.user('g');
    await s.project('secret', 'acme', 'm');
    await s.artifact('shared', 'acme', null, 'm');
    await s.share('artifact', 'shared', 'g', 'viewer'); // g is a guest in acme
    const c = await connect({ userId: 'g' });
    const hidden = await call(c, 'list_artifacts', { entity: 'acme', project: 'secret' });
    const missing = await call(c, 'list_artifacts', { entity: 'acme', project: 'nope' });
    expect(hidden.content[0].text).toBe('not_found: project not found');
    expect(missing.content[0].text).toBe('not_found: project not found');
  });
});

describe('mcp http', () => {
  it('body larger than the upload cap → 413 before parsing (content-length)', async () => {
    ctx.config.maxUploadBytes = 1000;
    const { token } = await createApiToken(ctx, { userId: 'm' }, { name: 't', scope: 'write' });
    const big = 'x'.repeat(5_000_000);
    const res = await handleMcp(ctx, new Request('http://localhost:3000/mcp', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'content-length': String(big.length) }, body: big }));
    expect(res.status).toBe(413);
  });

  it('streamed body without content-length over the cap → 413', async () => {
    ctx.config.maxUploadBytes = 1000;
    const { token } = await createApiToken(ctx, { userId: 'm' }, { name: 't', scope: 'write' });
    const chunk = new TextEncoder().encode('x'.repeat(100_000));
    let n = 0;
    const body = new ReadableStream({ pull(c) { if (n++ < 50) c.enqueue(chunk); else c.close(); } });
    const res = await handleMcp(ctx, new Request('http://localhost:3000/mcp', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body, duplex: 'half' } as RequestInit));
    expect(res.status).toBe(413);
  });

  it('a read token gets a 1 MiB body cap; one user has at most MAX_BIG_POSTS_PER_USER big bodies in flight', async () => {
    const { token: read } = await createApiToken(ctx, { userId: 'm' }, { name: 'r', scope: 'read' });
    const post = (token: string, body: BodyInit, extra: RequestInit = {}) =>
      handleMcp(ctx, new Request('http://localhost:3000/mcp', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body, ...extra } as RequestInit));
    const MiB = 1_048_576;
    expect((await post(read, 'x'.repeat(2 * MiB))).status).toBe(413);
    // Big bodies that never finish keep their slots: the next big POST of that user is refused, small calls are not.
    const { token } = await createApiToken(ctx, { userId: 'm' }, { name: 'w', scope: 'write' });
    const stalls: ReadableStreamDefaultController[] = [];
    const pending = Array.from({ length: MAX_BIG_POSTS_PER_USER }, () => post(token, new ReadableStream({ start(c) { c.enqueue(new Uint8Array(MiB + 1)); stalls.push(c); } }), { duplex: 'half' } as RequestInit));
    // Polls until every stalled request got past auth and holds its slot (a probe that gets through frees its own at once).
    await expect.poll(async () => (await post(token, 'x'.repeat(MiB + 1))).status).toBe(429);
    expect((await post(token, '{}')).status).not.toBe(429);
    for (const c of stalls) c.close();
    await Promise.all(pending);
    expect((await post(token, 'x'.repeat(MiB + 1))).status).not.toBe(429); // slots released
  });

  it('no bearer → 401 with WWW-Authenticate', async () => {
    const res = await handleMcp(ctx, new Request('http://localhost:3000/mcp', { method: 'POST', body: '{}' }));
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toMatch(/^Bearer/);
  });

  it('valid bearer → initialize succeeds', async () => {
    const { token } = await createApiToken(ctx, { userId: 'm' }, { name: 't', scope: 'write' });
    const res = await handleMcp(ctx, new Request('http://localhost:3000/mcp', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } }),
    }));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('artifactgate');
  });
});
