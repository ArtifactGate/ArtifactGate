import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '@/domain/ctx';
import { MAX_FILES, downloadVersion, getArtifact, listArtifacts, listVersions, publishArtifact, readArtifactFile, restoreVersion, updateArtifact, type FileInput } from '@/domain/artifacts';
import { createProject } from '@/domain/projects';
import { Conflict, Forbidden, InvalidInput, NotFound } from '@/domain/errors';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let blobDir: string;
let cleanup: () => Promise<void>;

beforeEach(async () => {
  ({ ctx, cleanup, blobDir } = await testCtx());
  const s = seed(ctx.db);
  for (const u of ['m', 'v', 'x', 'stranger']) await s.user(u);
  await s.entity('e1', 'm');
  await s.member('e1', 'm');
  await s.member('e1', 'v');
  await s.project('p1', 'e1', 'm');
  await s.share('project', 'p1', 'm', 'editor');
  await s.share('project', 'p1', 'v', 'viewer');
  await s.share('project', 'p1', 'x', 'editor'); // external collaborator
});
afterEach(async () => cleanup());

const html = (body: string, extra: FileInput[] = []): FileInput[] => [{ path: 'index.html', content: `<h1>${body}</h1>`, encoding: 'utf8' }, ...extra];
const css: FileInput = { path: 'style.css', content: 'h1{color:red}', encoding: 'utf8' };
const text = async (artifactId: string, p: string, version?: number) =>
  new TextDecoder().decode((await readArtifactFile(ctx, { userId: 'm' }, { artifactId, path: p, version })).bytes);
const countFiles = (d: string): number =>
  fs.readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? countFiles(path.join(d, e.name)) : 1), 0);

describe('publish', () => {
  it('publish html into project creates v1 with files', async () => {
    const { artifact, version } = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'My Plan', kind: 'html', files: html('v1', [css]) });
    expect(version.number).toBe(1);
    expect(artifact.slug).toBe('my-plan');
    expect(artifact.current_version_id).toBe(version.id);
    const got = await getArtifact(ctx, { userId: 'v' }, { artifactId: artifact.id });
    expect(got.files.map((f) => f.path).sort()).toEqual(['index.html', 'style.css']);
    expect(await text(artifact.id, 'index.html')).toBe('<h1>v1</h1>');
  });

  it('refuses more than MAX_FILES files, however small', async () => {
    const many = Array.from({ length: MAX_FILES }, (_, i): FileInput => ({ path: `f${i}.css`, content: '', encoding: 'utf8' }));
    await expect(publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'Many', kind: 'html', files: html('x', many) })).rejects.toThrow(/at most 10000 files/);
  });

  it('publish loose artifact makes creator owner', async () => {
    const { artifact } = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', title: 'Loose', kind: 'markdown', files: [{ path: 'index.md', content: '# hi', encoding: 'utf8' }] });
    expect(artifact.project_id).toBeNull();
    const share = await ctx.db.selectFrom('share_members').selectAll().where('target_id', '=', artifact.id).execute();
    expect(share).toMatchObject([{ target_type: 'artifact', user_id: 'm', role: 'owner' }]);
    await expect(getArtifact(ctx, { userId: 'v' }, { artifactId: artifact.id })).rejects.toBeInstanceOf(NotFound);
  });

  it('publish without index.html → InvalidInput', async () => {
    await expect(publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'x', kind: 'html', files: [css] })).rejects.toBeInstanceOf(InvalidInput);
  });

  it('oversized upload → InvalidInput and no blob written', async () => {
    ctx.config.maxUploadBytes = 10;
    await expect(publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'x', kind: 'html', files: html('this is way more than ten bytes') })).rejects.toBeInstanceOf(InvalidInput);
    expect(countFiles(blobDir)).toBe(0);
  });

  it('bad path in any file → InvalidInput and no blob written', async () => {
    await expect(publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'x', kind: 'html', files: html('ok', [{ path: '../evil.js', content: 'x', encoding: 'utf8' }]) })).rejects.toBeInstanceOf(InvalidInput);
    expect(countFiles(blobDir)).toBe(0);
  });

  it('slug collision in entity gets -2 suffix', async () => {
    await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'Same', kind: 'html', files: html('a') });
    const { artifact } = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'Same', kind: 'html', files: html('b') });
    expect(artifact.slug).toBe('same-2');
  });

  it('viewer cannot publish (Forbidden); non-member gets NotFound', async () => {
    await expect(publishArtifact(ctx, { userId: 'v' }, { entityId: 'e1', projectId: 'p1', title: 'x', kind: 'html', files: html('x') })).rejects.toBeInstanceOf(Forbidden);
    await expect(publishArtifact(ctx, { userId: 'stranger' }, { entityId: 'e1', projectId: 'p1', title: 'x', kind: 'html', files: html('x') })).rejects.toBeInstanceOf(NotFound);
  });

  it("external collaborator can't publish loose artifact into entity (Forbidden)", async () => {
    await expect(publishArtifact(ctx, { userId: 'x' }, { entityId: 'e1', title: 'x', kind: 'html', files: html('x') })).rejects.toBeInstanceOf(Forbidden);
    // but can publish into the project they're editor on
    await expect(publishArtifact(ctx, { userId: 'x' }, { entityId: 'e1', projectId: 'p1', title: 'x', kind: 'html', files: html('x') })).resolves.toBeTruthy();
  });

  it('projectId from another entity → InvalidInput', async () => {
    const s = seed(ctx.db);
    await s.entity('e2', 'm');
    await s.project('p2', 'e2', 'm');
    await s.share('project', 'p2', 'm', 'owner');
    await expect(publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p2', title: 'x', kind: 'html', files: html('x') })).rejects.toBeInstanceOf(InvalidInput);
  });
});

describe('versions', () => {
  it('update creates v2; v1 files unchanged and readable', async () => {
    const { artifact } = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'P', kind: 'html', files: html('one') });
    const v2 = await updateArtifact(ctx, { userId: 'm' }, { artifactId: artifact.id, files: html('two'), message: 'second' });
    expect(v2.number).toBe(2);
    expect(await text(artifact.id, 'index.html')).toBe('<h1>two</h1>');
    expect(await text(artifact.id, 'index.html', 1)).toBe('<h1>one</h1>');
  });

  it('identical file in v1 and v2 stored once (same sha)', async () => {
    const { artifact } = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'P', kind: 'html', files: html('one', [css]) });
    await updateArtifact(ctx, { userId: 'm' }, { artifactId: artifact.id, files: html('two', [css]) });
    const v1 = await getArtifact(ctx, { userId: 'm' }, { artifactId: artifact.id, version: 1 });
    const v2 = await getArtifact(ctx, { userId: 'm' }, { artifactId: artifact.id, version: 2 });
    expect(v1.files.find((f) => f.path === 'style.css')!.sha256).toBe(v2.files.find((f) => f.path === 'style.css')!.sha256);
    expect(countFiles(blobDir)).toBe(3); // one css + two html
  });

  it('20 concurrent updates yield numbers 2..21 with no gaps', async () => {
    const { artifact } = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'P', kind: 'html', files: html('0') });
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => updateArtifact(ctx, { userId: 'm' }, { artifactId: artifact.id, files: html(String(i + 1)) })));
    expect(results.map((v) => v.number).sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 2));
    const cur = await getArtifact(ctx, { userId: 'm' }, { artifactId: artifact.id });
    expect(cur.version.number).toBe(21);
  }, 15_000); // 20 concurrent transactions; slow when the pg suite runs in parallel

  it('viewer cannot update (Forbidden)', async () => {
    const { artifact } = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'P', kind: 'html', files: html('0') });
    await expect(updateArtifact(ctx, { userId: 'v' }, { artifactId: artifact.id, files: html('1') })).rejects.toBeInstanceOf(Forbidden);
  });

  it('unknown version → NotFound', async () => {
    const { artifact } = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'P', kind: 'html', files: html('0') });
    await expect(getArtifact(ctx, { userId: 'm' }, { artifactId: artifact.id, version: 9 })).rejects.toBeInstanceOf(NotFound);
  });
});

describe('lower-case paths', () => {
  it('stores every path in lower case; two spellings of one path are one duplicate', async () => {
    const { artifact } = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'Case', kind: 'html', files: [
      { path: 'INDEX.html', content: '<img src="Img/Logo.PNG">', encoding: 'utf8' }, { path: 'Img/Logo.PNG', content: 'png', encoding: 'utf8' },
    ] });
    expect((await getArtifact(ctx, { userId: 'm' }, { artifactId: artifact.id })).files.map((f) => f.path)).toEqual(['img/logo.png', 'index.html']);
    expect(await text(artifact.id, 'Img/Logo.PNG')).toBe('png'); // reads fold too
    await expect(updateArtifact(ctx, { userId: 'm' }, { artifactId: artifact.id, files: html('x', [css, { ...css, path: 'STYLE.css' }]) }))
      .rejects.toThrow(/duplicate file path style.css \(paths are stored in lower case: STYLE.css\)/);
    const { artifact: f } = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'Sheet', kind: 'file', files: [{ path: 'Q4 Report.CSV', content: 'a', encoding: 'utf8' }] });
    expect((await getArtifact(ctx, { userId: 'm' }, { artifactId: f.id })).files.map((x) => x.path)).toEqual(['q4 report.csv']);
  });

  it('a version stored before folding keeps its capitals; a partial update replaces and removes them by any spelling', async () => {
    const id = (await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'Old', kind: 'html', files: html('old', [css]) })).artifact.id;
    // Simulate an old version: rename its stored rows to mixed case.
    const vid = (await getArtifact(ctx, { userId: 'm' }, { artifactId: id })).version.id;
    await ctx.db.updateTable('version_files').set({ path: 'Style.CSS' }).where('version_id', '=', vid).where('path', '=', 'style.css').execute();
    expect(await text(id, 'style.css')).toBe('h1{color:red}');
    await updateArtifact(ctx, { userId: 'm' }, { artifactId: id, files: [{ path: 'STYLE.css', content: 'b{}', encoding: 'utf8' }], partial: true });
    expect((await getArtifact(ctx, { userId: 'm' }, { artifactId: id })).files.map((f) => f.path)).toEqual(['index.html', 'style.css']);
    expect(await text(id, 'style.css')).toBe('b{}');
    await ctx.db.updateTable('version_files').set({ path: 'Style.CSS' }).where('path', '=', 'style.css').execute();
    await updateArtifact(ctx, { userId: 'm' }, { artifactId: id, files: [], remove: ['style.css'], partial: true });
    expect((await getArtifact(ctx, { userId: 'm' }, { artifactId: id })).files.map((f) => f.path)).toEqual(['index.html']);
  });
});

describe('partial update', () => {
  const data = (v: string): FileInput => ({ path: 'data.json', content: `{"v":${v}}`, encoding: 'utf8' });
  const paths = async (artifactId: string, version?: number) => (await getArtifact(ctx, { userId: 'm' }, { artifactId, version })).files.map((f) => f.path);
  const start = async () => (await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'Report', kind: 'html', files: html('report', [css, data('1')]) })).artifact.id;

  it('sends only data.json: the other files carry over with the same blobs', async () => {
    const id = await start();
    const v2 = await updateArtifact(ctx, { userId: 'm' }, { artifactId: id, files: [data('2')], partial: true });
    expect(v2.number).toBe(2);
    expect(await paths(id)).toEqual(['data.json', 'index.html', 'style.css']);
    expect(await text(id, 'data.json')).toBe('{"v":2}');
    expect(await text(id, 'data.json', 1)).toBe('{"v":1}');
    const [one, two] = [await getArtifact(ctx, { userId: 'm' }, { artifactId: id, version: 1 }), await getArtifact(ctx, { userId: 'm' }, { artifactId: id })];
    expect(two.files.find((f) => f.path === 'index.html')!.sha256).toBe(one.files.find((f) => f.path === 'index.html')!.sha256);
  });

  it('adds new paths and removes listed ones; the search index keeps the kept pages', async () => {
    const id = await start();
    await updateArtifact(ctx, { userId: 'm' }, { artifactId: id, files: [{ path: 'notes/today.html', content: '<p>today</p>', encoding: 'utf8' }], remove: ['style.css'], partial: true });
    expect(await paths(id)).toEqual(['data.json', 'index.html', 'notes/today.html']);
    const row = await ctx.db.selectFrom('artifact_search').select('body_text').where('artifact_id', '=', id).executeTakeFirstOrThrow();
    expect(row.body_text).toContain('report');
    expect(row.body_text).toContain('today');
    // Remove alone is a change too.
    expect((await updateArtifact(ctx, { userId: 'm' }, { artifactId: id, files: [], remove: ['notes/today.html'], partial: true })).number).toBe(3);
    expect(await paths(id)).toEqual(['data.json', 'index.html']);
  });

  it('refuses what would break the version or makes no sense', async () => {
    const id = await start();
    const up = (input: Partial<Parameters<typeof updateArtifact>[2]>) => updateArtifact(ctx, { userId: 'm' }, { artifactId: id, files: [], partial: true, ...input });
    await expect(up({ remove: ['index.html'] })).rejects.toThrow(/needs an index.html/);
    await expect(up({ remove: ['nope.css'] })).rejects.toThrow(/cannot remove nope.css: not in v1/);
    await expect(up({ files: [css], remove: ['style.css'] })).rejects.toThrow(/both sent and removed/);
    await expect(up({})).rejects.toThrow(/nothing to change/);
    await expect(up({ remove: ['style.css'], partial: false })).rejects.toThrow(/remove needs partial/);
    await expect(up({ files: [data('2')], expectedVersion: 5 })).rejects.toBeInstanceOf(Conflict);
    await expect(updateArtifact(ctx, { userId: 'v' }, { artifactId: id, files: [data('2')], partial: true })).rejects.toBeInstanceOf(Forbidden);
    expect((await getArtifact(ctx, { userId: 'm' }, { artifactId: id })).version.number).toBe(1);
  });

  it('a file artifact may replace its one file under the same name only', async () => {
    const { artifact } = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'CSV', kind: 'file', files: [{ path: 'a.csv', content: 'x', encoding: 'utf8' }] });
    await updateArtifact(ctx, { userId: 'm' }, { artifactId: artifact.id, files: [{ path: 'a.csv', content: 'y', encoding: 'utf8' }], partial: true });
    await expect(updateArtifact(ctx, { userId: 'm' }, { artifactId: artifact.id, files: [{ path: 'b.csv', content: 'z', encoding: 'utf8' }], partial: true }))
      .rejects.toThrow(/exactly one file/);
  });

  it('concurrent partial updates of different files both land (no lost update)', async () => {
    const id = await start();
    await Promise.all(['a', 'b', 'c'].map((n) => updateArtifact(ctx, { userId: 'm' }, { artifactId: id, files: [{ path: `${n}.json`, content: n, encoding: 'utf8' }], partial: true })));
    expect(await paths(id)).toEqual(['a.json', 'b.json', 'c.json', 'data.json', 'index.html', 'style.css']);
    expect((await getArtifact(ctx, { userId: 'm' }, { artifactId: id })).version.number).toBe(4);
  });
});

describe('list and audit', () => {
  it('list returns only visible, excludes soft-deleted', async () => {
    const a = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'In project', kind: 'html', files: html('a') });
    await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', title: 'Loose mine', kind: 'html', files: html('b') });
    const del = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'Gone', kind: 'html', files: html('c') });
    await ctx.db.updateTable('artifacts').set({ deleted_at: new Date().toISOString() }).where('id', '=', del.artifact.id).execute();

    expect((await listArtifacts(ctx, { userId: 'm' }, { entityId: 'e1' })).map((x) => x.title).sort()).toEqual(['In project', 'Loose mine']);
    expect((await listArtifacts(ctx, { userId: 'v' }, { entityId: 'e1' })).map((x) => x.title)).toEqual(['In project']);
    expect((await listArtifacts(ctx, { userId: 'm' }, { projectId: 'p1' })).map((x) => x.id)).toEqual([a.artifact.id]);
    expect(await listArtifacts(ctx, { userId: 'stranger' }, {})).toEqual([]);
  });

  it('artifact share inside a project lists only that artifact', async () => {
    const s = seed(ctx.db);
    await s.user('ext');
    const a = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'Shared one', kind: 'html', files: html('a') });
    await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'Other', kind: 'html', files: html('b') });
    await s.share('artifact', a.artifact.id, 'ext', 'viewer');
    expect((await listArtifacts(ctx, { userId: 'ext' }, { entityId: 'e1' })).map((x) => x.id)).toEqual([a.artifact.id]);
  });

  it('audit rows artifact.published / artifact.versioned written', async () => {
    const { artifact } = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'P', kind: 'html', files: html('0') });
    await updateArtifact(ctx, { userId: 'm' }, { artifactId: artifact.id, files: html('1') });
    const rows = await ctx.db.selectFrom('audit_events').select(['action', 'target_id', 'entity_id']).where('target_id', '=', artifact.id).orderBy('at').execute();
    expect(rows.map((r) => r.action)).toEqual(['artifact.published', 'artifact.versioned']);
    expect(rows.every((r) => r.entity_id === 'e1')).toBe(true);
  });
});

describe('projects', () => {
  it('entity member creates project and becomes owner; external collaborator cannot', async () => {
    const p = await createProject(ctx, { userId: 'v' }, { entityId: 'e1', name: 'New Thing' });
    expect(p.slug).toBe('new-thing');
    const share = await ctx.db.selectFrom('share_members').selectAll().where('target_id', '=', p.id).execute();
    expect(share).toMatchObject([{ target_type: 'project', user_id: 'v', role: 'owner' }]);
    await expect(createProject(ctx, { userId: 'x' }, { entityId: 'e1', name: 'Nope' })).rejects.toBeInstanceOf(Forbidden);
  });
});

describe('version tools', () => {
  const m = { userId: 'm' };
  const twoVersions = async () => {
    const { artifact } = await publishArtifact(ctx, m, { entityId: 'e1', projectId: 'p1', title: 'V', kind: 'html', files: html('alpha one', [css]) });
    await updateArtifact(ctx, m, { artifactId: artifact.id, files: html('beta two') });
    return artifact.id;
  };
  const versionCount = async (id: string) => (await ctx.db.selectFrom('versions').select('id').where('artifact_id', '=', id).execute()).length;

  it('restoreVersion creates v3 with v1 files and message "Restored from v1"', async () => {
    const id = await twoVersions();
    const blobs = countFiles(blobDir);
    const v = await restoreVersion(ctx, m, { artifactId: id, version: 1 });
    expect(v.number).toBe(3);
    expect(v.message).toBe('Restored from v1');
    expect(await text(id, 'index.html')).toBe('<h1>alpha one</h1>');
    expect((await getArtifact(ctx, m, { artifactId: id })).files.map((f) => f.path)).toEqual(['index.html', 'style.css']);
    expect(countFiles(blobDir)).toBe(blobs);
  });

  it('restore of the current version is refused', async () => {
    const id = await twoVersions();
    await expect(restoreVersion(ctx, m, { artifactId: id, version: 2 })).rejects.toBeInstanceOf(InvalidInput);
    expect(await versionCount(id)).toBe(2);
  });

  it('restore needs editor; strangers and missing versions get NotFound', async () => {
    const id = await twoVersions();
    await expect(restoreVersion(ctx, { userId: 'v' }, { artifactId: id, version: 1 })).rejects.toBeInstanceOf(Forbidden);
    await expect(restoreVersion(ctx, { userId: 'stranger' }, { artifactId: id, version: 1 })).rejects.toBeInstanceOf(NotFound);
    await expect(restoreVersion(ctx, m, { artifactId: id, version: 9 })).rejects.toBeInstanceOf(NotFound);
    expect(await versionCount(id)).toBe(2);
  });

  it('restore updates the search index', async () => {
    const id = await twoVersions();
    await restoreVersion(ctx, m, { artifactId: id, version: 1 });
    const row = await ctx.db.selectFrom('artifact_search').selectAll().where('artifact_id', '=', id).executeTakeFirstOrThrow();
    expect(row.body_text).toContain('alpha one');
    expect(row.body_text).not.toContain('beta two');
  });

  it('restore honours expectedVersion', async () => {
    const id = await twoVersions();
    await expect(restoreVersion(ctx, m, { artifactId: id, version: 1, expectedVersion: 1 })).rejects.toThrow('artifact is at v2, not v1');
  });

  it('expectedVersion mismatch is a Conflict naming the current version', async () => {
    const id = await twoVersions();
    const p = updateArtifact(ctx, m, { artifactId: id, files: html('c'), expectedVersion: 1 });
    await expect(p).rejects.toBeInstanceOf(Conflict);
    await expect(updateArtifact(ctx, m, { artifactId: id, files: html('c'), expectedVersion: 1 })).rejects.toThrow('artifact is at v2, not v1');
    expect((await updateArtifact(ctx, m, { artifactId: id, files: html('c'), expectedVersion: 2 })).number).toBe(3);
  });

  it('parallel updates with the same expectedVersion: exactly one wins', async () => {
    const { artifact } = await publishArtifact(ctx, m, { entityId: 'e1', projectId: 'p1', title: 'P', kind: 'html', files: html('1') });
    const r = await Promise.allSettled([
      updateArtifact(ctx, m, { artifactId: artifact.id, files: html('a'), expectedVersion: 1 }),
      updateArtifact(ctx, m, { artifactId: artifact.id, files: html('b'), expectedVersion: 1 }),
    ]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    const rejected = r.find((x) => x.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(Conflict);
    expect(await versionCount(artifact.id)).toBe(2);
  });

  it('listVersions is newest first with author and file counts; strangers get NotFound', async () => {
    const id = await twoVersions();
    const list = await listVersions(ctx, { userId: 'v' }, { artifactId: id });
    expect(list.map((x) => [x.number, x.files])).toEqual([[2, 1], [1, 2]]);
    expect(list[0]).toMatchObject({ message: null });
    expect(typeof list[0].author).toBe('string');
    await expect(listVersions(ctx, { userId: 'stranger' }, { artifactId: id })).rejects.toBeInstanceOf(NotFound);
  });

  it('downloadVersion: one file raw, several files as zip, any version', async () => {
    const { artifact: md } = await publishArtifact(ctx, m, { entityId: 'e1', projectId: 'p1', title: 'Notes', kind: 'markdown', files: [{ path: 'index.md', content: '# n', encoding: 'utf8' }] });
    const one = await downloadVersion(ctx, { userId: 'v' }, { artifactId: md.id });
    expect(one).toMatchObject({ filename: 'notes-v1.md' });
    expect(one.contentType).toMatch(/^text\/markdown/);
    expect(new TextDecoder().decode(one.bytes)).toBe('# n');

    const id = await twoVersions();
    const latest = await downloadVersion(ctx, m, { artifactId: id });
    expect(latest.filename).toBe('v-v2.html');
    const v1 = await downloadVersion(ctx, m, { artifactId: id, version: 1 });
    expect(v1).toMatchObject({ filename: 'v-v1.zip', contentType: 'application/zip' });
    expect(Buffer.from(v1.bytes.subarray(0, 4)).toString('hex')).toBe('504b0304');
  });

  it('downloadVersion: strangers and deleted artifacts get NotFound', async () => {
    const id = await twoVersions();
    await expect(downloadVersion(ctx, { userId: 'stranger' }, { artifactId: id })).rejects.toBeInstanceOf(NotFound);
    await ctx.db.updateTable('artifacts').set({ deleted_at: new Date().toISOString() }).where('id', '=', id).execute();
    await expect(downloadVersion(ctx, m, { artifactId: id })).rejects.toBeInstanceOf(NotFound);
  });
});
