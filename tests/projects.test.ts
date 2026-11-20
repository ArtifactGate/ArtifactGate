import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { deleteArtifact, moveArtifact, publishArtifact, restoreVersion, updateArtifact, type FileInput } from '@/domain/artifacts';
import { addComment } from '@/domain/comments';
import { Conflict, Forbidden, InvalidInput, NotFound } from '@/domain/errors';
import { getProject, renameProject, resolveProject, setProjectArchived } from '@/domain/projects';
import { seed, testCtx } from './helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
const o = { userId: 'o' };
const html = (b: string): FileInput[] => [{ path: 'index.html', content: `<p>${b}</p>`, encoding: 'utf8' }];
const audits = (action: string) => ctx.db.selectFrom('audit_events').selectAll().where('action', '=', action).execute();

beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  for (const u of ['o', 'ed', 'stranger']) await s.user(u);
  await s.entity('e1', 'o');
  await s.member('e1', 'o');
  await s.member('e1', 'ed');
  await s.project('p1', 'e1', 'o');
  await s.project('p2', 'e1', 'o');
  await s.share('project', 'p1', 'o', 'owner');
  await s.share('project', 'p2', 'o', 'owner');
  await s.share('project', 'p1', 'ed', 'editor');
});
afterEach(async () => cleanup());

describe('renameProject', () => {
  it('owner renames; the slug stays; audited', async () => {
    await renameProject(ctx, o, { projectId: 'p1', name: '  Roadmap 2027 ' });
    const p = await getProject(ctx, o, 'p1');
    expect(p).toMatchObject({ name: 'Roadmap 2027', slug: 'p1' });
    expect((await audits('project.renamed'))[0]).toMatchObject({ target_id: 'p1', entity_id: 'e1' });
  });

  it('editor Forbidden, stranger NotFound, blank name InvalidInput', async () => {
    await expect(renameProject(ctx, { userId: 'ed' }, { projectId: 'p1', name: 'x' })).rejects.toBeInstanceOf(Forbidden);
    await expect(renameProject(ctx, { userId: 'stranger' }, { projectId: 'p1', name: 'x' })).rejects.toBeInstanceOf(NotFound);
    await expect(renameProject(ctx, o, { projectId: 'p1', name: '   ' })).rejects.toBeInstanceOf(InvalidInput);
  });
});

describe('resolveProject by name after a rename', () => {
  it('finds a renamed project by its new name instead of creating a duplicate; archive still applies', async () => {
    await renameProject(ctx, o, { projectId: 'p1', name: 'Roadmap 2027' });
    await expect(resolveProject(ctx, o, { entityId: 'e1', projectSlug: 'roadmap 2027', createIfMissing: true })).resolves.toMatchObject({ id: 'p1' });
    expect((await ctx.db.selectFrom('projects').select('id').where('entity_id', '=', 'e1').execute()).length).toBe(2);
    await setProjectArchived(ctx, o, { projectId: 'p1', archived: true });
    const p = await resolveProject(ctx, o, { entityId: 'e1', projectSlug: 'Roadmap 2027', createIfMissing: true });
    await expect(publishArtifact(ctx, o, { entityId: 'e1', projectId: p.id, title: 'X', kind: 'html', files: html('x') })).rejects.toThrow('project is archived');
    await expect(resolveProject(ctx, { userId: 'stranger' }, { entityId: 'e1', projectSlug: 'Roadmap 2027', createIfMissing: false })).rejects.toBeInstanceOf(NotFound);
  });
});

describe('archive', () => {
  it('owner archives and unarchives; audited; editor Forbidden', async () => {
    await expect(setProjectArchived(ctx, { userId: 'ed' }, { projectId: 'p1', archived: true })).rejects.toBeInstanceOf(Forbidden);
    await setProjectArchived(ctx, o, { projectId: 'p1', archived: true });
    expect((await getProject(ctx, o, 'p1')).archived_at).not.toBeNull();
    await setProjectArchived(ctx, o, { projectId: 'p1', archived: true }); // idempotent
    expect(await audits('project.archived')).toHaveLength(1);
    await setProjectArchived(ctx, o, { projectId: 'p1', archived: false });
    expect((await getProject(ctx, o, 'p1')).archived_at).toBeNull();
    expect(await audits('project.unarchived')).toHaveLength(1);
  });

  it('an archived project refuses new work, and only that', async () => {
    const { artifact } = await publishArtifact(ctx, o, { entityId: 'e1', projectId: 'p1', title: 'A', kind: 'html', files: html('1') });
    await updateArtifact(ctx, o, { artifactId: artifact.id, files: html('2') });
    const { artifact: loose } = await publishArtifact(ctx, o, { entityId: 'e1', title: 'Loose', kind: 'html', files: html('l') });
    await setProjectArchived(ctx, o, { projectId: 'p1', archived: true });

    await expect(publishArtifact(ctx, o, { entityId: 'e1', projectId: 'p1', title: 'B', kind: 'html', files: html('b') })).rejects.toThrow('project is archived');
    await expect(resolveProject(ctx, o, { entityId: 'e1', projectSlug: 'p1', createIfMissing: true })).resolves.toMatchObject({ id: 'p1' });
    await expect(updateArtifact(ctx, o, { artifactId: artifact.id, files: html('3') })).rejects.toBeInstanceOf(Conflict);
    await expect(restoreVersion(ctx, o, { artifactId: artifact.id, version: 1 })).rejects.toBeInstanceOf(Conflict);
    await expect(moveArtifact(ctx, o, { artifactId: loose.id, toProjectId: 'p1' })).rejects.toBeInstanceOf(Conflict);

    await expect(addComment(ctx, o, { artifactId: artifact.id, body: 'still fine' })).resolves.toBeTruthy();
    await moveArtifact(ctx, o, { artifactId: artifact.id, toProjectId: 'p2' }); // moving out is allowed
    await moveArtifact(ctx, o, { artifactId: artifact.id, toProjectId: null });
    await deleteArtifact(ctx, o, artifact.id);

    await setProjectArchived(ctx, o, { projectId: 'p1', archived: false });
    await expect(publishArtifact(ctx, o, { entityId: 'e1', projectId: 'p1', title: 'B', kind: 'html', files: html('b') })).resolves.toBeTruthy();
  });
});
