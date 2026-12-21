import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { artifactsAtLeast, effectiveRole, foldersAtLeast, requireEntityCreator, type Role } from '@/domain/access';
import { deleteArtifact, getArtifact, listArtifacts, listDeletedArtifacts, moveArtifact, publishArtifact, restoreArtifact } from '@/domain/artifacts';
import { Conflict, Forbidden, InvalidInput, NotFound } from '@/domain/errors';
import {
  createFolder, deleteFolder, folderIdBySlug, getFolder, listDeletedFolders, listFolders, listProjectFolders, renameFolder,
  resolveFolder, resolveFolderPath, restoreFolder, sharedFolders, visibleFolderPath,
} from '@/domain/folders';
import { setProjectArchived } from '@/domain/projects';
import { moveDestinations, parseDestination } from '@/domain/move-targets';
import { resolveArtifactLink } from '@/domain/links';
import { setShareMember } from '@/domain/sharing';
import { createInvite, acceptInvite } from '@/domain/invites';
import { listAudit } from '@/domain/audit-log';
import { runGc } from '@/jobs/gc';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;

// e1: admin ea; members m (project editor), o (project owner), fo (owner on folder f1 only), fv (viewer on subfolder
// f1s only), av (viewer on artifact a-sub only), x (outsider, editor on f2). p1 holds f1 → f1s and f2; artifacts:
// a-root (project root), a-f1 (in f1), a-sub (in f1s), a-f2 (in f2). p2: another project of e1.
beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  for (const u of ['root', 'ea', 'm', 'o', 'fo', 'fv', 'av', 'x', 'stranger']) await s.user(u, { admin: u === 'root' });
  await s.entity('e1', 'root');
  await s.entity('e2', 'root');
  await s.member('e1', 'ea', 'admin');
  for (const u of ['m', 'o', 'fo', 'fv', 'av']) await s.member('e1', u);
  await s.project('p1', 'e1', 'o');
  await s.project('p2', 'e1', 'o');
  await s.project('q1', 'e2', 'root');
  await s.folder('f1', 'e1', 'p1', null, 'o');
  await s.folder('f1s', 'e1', 'p1', 'f1', 'o');
  await s.folder('f2', 'e1', 'p1', null, 'o');
  for (const [a, f] of [['a-root', null], ['a-f1', 'f1'], ['a-sub', 'f1s'], ['a-f2', 'f2']] as const) {
    await s.artifact(a, 'e1', 'p1', 'o');
    await s.file(a, f);
  }
  await s.share('project', 'p1', 'o', 'owner');
  await s.share('project', 'p2', 'o', 'owner');
  await s.share('project', 'p1', 'm', 'editor');
  await s.share('folder', 'f1', 'fo', 'owner');
  await s.share('folder', 'f1s', 'fv', 'viewer');
  await s.share('artifact', 'a-sub', 'av', 'viewer');
  await s.share('folder', 'f2', 'x', 'editor');
});
afterEach(async () => cleanup());

const F = (id: string) => ({ type: 'folder' as const, id });
const A = (id: string) => ({ type: 'artifact' as const, id });
const P = (id: string) => ({ type: 'project' as const, id });
const u = (userId: string) => ({ userId });
const md = (t: string) => [{ path: 'index.md', content: `# ${t}`, encoding: 'utf8' as const }];

describe('access through folders', () => {
  it('a folder share reaches its subfolder and the artifacts in both, not siblings or the project', async () => {
    expect(await effectiveRole(ctx, u('fo'), F('f1'))).toBe('owner');
    expect(await effectiveRole(ctx, u('fo'), F('f1s'))).toBe('owner');
    expect(await effectiveRole(ctx, u('fo'), A('a-f1'))).toBe('owner');
    expect(await effectiveRole(ctx, u('fo'), A('a-sub'))).toBe('owner');
    for (const t of [F('f2'), A('a-f2'), A('a-root'), P('p1')]) expect(await effectiveRole(ctx, u('fo'), t)).toBeNull();
  });

  it('a subfolder share does not reach the parent folder or the project', async () => {
    expect(await effectiveRole(ctx, u('fv'), A('a-sub'))).toBe('viewer');
    for (const t of [F('f1'), A('a-f1'), P('p1')]) expect(await effectiveRole(ctx, u('fv'), t)).toBeNull();
  });

  it('the highest role in the chain wins; project roles reach every folder', async () => {
    await seed(ctx.db).share('folder', 'f1', 'm', 'owner');
    expect(await effectiveRole(ctx, u('m'), A('a-sub'))).toBe('owner');
    expect(await effectiveRole(ctx, u('m'), A('a-f2'))).toBe('editor');
    expect(await effectiveRole(ctx, u('m'), F('f2'))).toBe('editor');
    expect(await effectiveRole(ctx, u('ea'), F('f1s'))).toBe('owner'); // entity admin
  });

  it('read tokens cap at viewer; project-narrowed tokens only reach their project', async () => {
    expect(await effectiveRole(ctx, { userId: 'fo', tokenScope: 'read' }, A('a-f1'))).toBe('viewer');
    expect(await effectiveRole(ctx, { userId: 'fo', tokenProjectId: 'p2' }, A('a-f1'))).toBeNull();
    expect(await effectiveRole(ctx, { userId: 'fo', tokenProjectId: 'p1' }, F('f1'))).toBe('owner');
  });

  it('batch checks agree with effectiveRole for every user, artifact and folder', async () => {
    const arts = await ctx.db.selectFrom('artifacts').select(['id', 'entity_id', 'project_id']).execute();
    const folders = await ctx.db.selectFrom('folders').select(['id', 'entity_id', 'project_id', 'parent_id']).execute();
    const rank: Role[] = ['viewer', 'commenter', 'editor', 'owner'];
    for (const user of ['root', 'ea', 'm', 'o', 'fo', 'fv', 'av', 'x', 'stranger']) {
      for (const min of rank) {
        const okA = await artifactsAtLeast(ctx, u(user), arts, min);
        const okF = await foldersAtLeast(ctx, u(user), folders, min);
        for (const a of arts) {
          const r = await effectiveRole(ctx, u(user), A(a.id));
          expect(okA.has(a.id), `${user} ${min} ${a.id}`).toBe(!!r && rank.indexOf(r) >= rank.indexOf(min));
        }
        for (const f of folders) {
          const r = await effectiveRole(ctx, u(user), F(f.id));
          expect(okF.has(f.id), `${user} ${min} ${f.id}`).toBe(!!r && rank.indexOf(r) >= rank.indexOf(min));
        }
      }
    }
  });

  it('listArtifacts mirrors the rules, and hides what the viewer may not see', async () => {
    const ids = async (user: string, input: Parameters<typeof listArtifacts>[2] = { entityId: 'e1' }) =>
      (await listArtifacts(ctx, u(user), input)).map((a) => a.id).sort();
    expect(await ids('fo')).toEqual(['a-f1', 'a-sub']);
    expect(await ids('fv')).toEqual(['a-sub']);
    expect(await ids('x')).toEqual(['a-f2']);
    expect(await ids('m')).toEqual(['a-f1', 'a-f2', 'a-root', 'a-sub']);
    expect(await ids('m', { projectId: 'p1', rootOnly: true })).toEqual(['a-root']);
    expect(await ids('fo', { folderId: 'f1' })).toEqual(['a-f1']);
    expect(await ids('fv', { folderId: 'f1' })).toEqual([]); // hidden folder → empty, like a hidden project
    const fo = await listArtifacts(ctx, u('fo'), { entityId: 'e1' });
    expect(fo.every((a) => a.project_id === null)).toBe(true);
    expect(fo.find((a) => a.id === 'a-sub')!.folder_id).toBe('f1s');
    const av = await listArtifacts(ctx, u('av'), { entityId: 'e1' });
    expect(av).toMatchObject([{ id: 'a-sub', project_id: null, folder_id: null }]);
  });

  it('getArtifact cuts project and folder to what the viewer sees', async () => {
    const { artifact } = await publishArtifact(ctx, u('o'), { entityId: 'e1', folderId: 'f1s', title: 'Deep', kind: 'markdown', files: md('deep') });
    await seed(ctx.db).share('artifact', artifact.id, 'av', 'viewer');
    const got = async (user: string) => (await getArtifact(ctx, u(user), { artifactId: artifact.id })).artifact;
    expect(await got('av')).toMatchObject({ project_id: null, folder_id: null });
    expect(await got('fv')).toMatchObject({ project_id: null, folder_id: 'f1s' });
    expect(await got('m')).toMatchObject({ project_id: 'p1', folder_id: 'f1s' });
  });

  it('folder paths are cut at the first visible level', async () => {
    expect((await visibleFolderPath(ctx, u('m'), 'f1s')).map((c) => c.id)).toEqual(['f1', 'f1s']);
    expect((await visibleFolderPath(ctx, u('fv'), 'f1s')).map((c) => c.id)).toEqual(['f1s']);
    expect(await visibleFolderPath(ctx, u('av'), 'f1s')).toEqual([]);
    const g = await getFolder(ctx, u('fv'), 'f1s');
    expect(g.project).toBeNull();
    expect(g.path.map((c) => c.id)).toEqual(['f1s']);
    expect((await getFolder(ctx, u('m'), 'f1s')).project?.id).toBe('p1');
  });

  it('a hidden folder is NotFound, same as a missing one', async () => {
    await expect(getFolder(ctx, u('fv'), 'f1')).rejects.toBeInstanceOf(NotFound);
    await expect(getFolder(ctx, u('stranger'), 'f1')).rejects.toBeInstanceOf(NotFound);
    await expect(getFolder(ctx, u('m'), 'nope')).rejects.toBeInstanceOf(NotFound);
    expect(await folderIdBySlug(ctx, 'e1', 'f1')).toBe('f1');
  });

  it('listFolders and listProjectFolders return only visible folders', async () => {
    expect((await listFolders(ctx, u('m'), { projectId: 'p1', parentId: null })).map((f) => f.id)).toEqual(['f1', 'f2']);
    expect((await listFolders(ctx, u('fo'), { projectId: 'p1', parentId: null })).map((f) => f.id)).toEqual(['f1']);
    expect((await listFolders(ctx, u('fv'), { projectId: 'p1', parentId: 'f1' })).map((f) => f.id)).toEqual(['f1s']);
    expect((await listProjectFolders(ctx, u('m'), 'p1')).map((f) => [f.id, f.role])).toEqual([['f1', 'editor'], ['f1s', 'editor'], ['f2', 'editor']]);
    expect((await listProjectFolders(ctx, u('fv'), 'p1')).map((f) => f.id)).toEqual(['f1s']);
  });

  it('sharedFolders lists folders reached only through a folder share', async () => {
    expect((await sharedFolders(ctx, u('fo'), 'e1')).map((f) => f.id)).toEqual(['f1']);
    expect((await sharedFolders(ctx, u('fv'), 'e1')).map((f) => f.id)).toEqual(['f1s']);
    expect(await sharedFolders(ctx, u('m'), 'e1')).toEqual([]); // sees them through the project
    await seed(ctx.db).share('folder', 'f1s', 'fo', 'viewer');
    expect((await sharedFolders(ctx, u('fo'), 'e1')).map((f) => f.id)).toEqual(['f1']); // f1s sits under f1
  });

  it('a folder-only collaborator is a known outsider for entity-level creation', async () => {
    await expect(requireEntityCreator(ctx, u('x'), 'e1')).rejects.toBeInstanceOf(Forbidden);
  });
});

describe('creating and naming folders', () => {
  it('editors create folders; the creator owns it; depth is limited to two', async () => {
    const f = await createFolder(ctx, u('m'), { projectId: 'p1', name: 'Reports' });
    expect(f.slug).toBe('reports');
    expect(await effectiveRole(ctx, u('m'), F(f.id))).toBe('owner');
    const sub = await createFolder(ctx, u('m'), { parentId: f.id, name: 'Reports' });
    expect(sub.slug).toBe('reports-2'); // unique per entity
    await expect(createFolder(ctx, u('m'), { parentId: sub.id, name: 'deeper' })).rejects.toBeInstanceOf(InvalidInput);
  });

  it('folder editors create subfolders; viewers and strangers cannot', async () => {
    await createFolder(ctx, u('x'), { parentId: 'f2', name: 'x-sub' });
    // An outsider never becomes owner.
    const xs = await ctx.db.selectFrom('share_members').select('user_id').where('target_type', '=', 'folder').where('user_id', '=', 'x').execute();
    expect(xs).toHaveLength(1);
    await expect(createFolder(ctx, u('fv'), { parentId: 'f1s', name: 'n' })).rejects.toBeInstanceOf(Forbidden);
    await expect(createFolder(ctx, u('stranger'), { projectId: 'p1', name: 'n' })).rejects.toBeInstanceOf(NotFound);
    await expect(createFolder(ctx, u('fo'), { projectId: 'p1', name: 'n' })).rejects.toBeInstanceOf(NotFound);
  });

  it('archived projects take no new folders', async () => {
    await setProjectArchived(ctx, u('o'), { projectId: 'p1', archived: true });
    await expect(createFolder(ctx, u('m'), { projectId: 'p1', name: 'n' })).rejects.toBeInstanceOf(Conflict);
  });

  it('concurrent creates of the same name get distinct slugs', async () => {
    const made = await Promise.all([1, 2, 3, 4].map(() => createFolder(ctx, u('m'), { projectId: 'p1', name: 'Same' })));
    expect(new Set(made.map((f) => f.slug)).size).toBe(4);
  });

  it('rename keeps the slug; needs editor on the folder', async () => {
    await renameFolder(ctx, u('m'), { folderId: 'f1', name: 'Quarterly' });
    const f = await getFolder(ctx, u('m'), 'f1');
    expect([f.name, f.slug]).toEqual(['Quarterly', 'f1']);
    await expect(renameFolder(ctx, u('fv'), { folderId: 'f1s', name: 'n' })).rejects.toBeInstanceOf(Forbidden);
  });

  it('resolveFolderPath matches slug or name and creates missing levels', async () => {
    expect((await resolveFolderPath(ctx, u('m'), { projectId: 'p1', path: 'F1/f1s', createIfMissing: false })).id).toBe('f1s');
    await expect(resolveFolderPath(ctx, u('m'), { projectId: 'p1', path: 'nope', createIfMissing: false })).rejects.toBeInstanceOf(NotFound);
    const made = await resolveFolderPath(ctx, u('m'), { projectId: 'p1', path: 'Design/Drafts', createIfMissing: true });
    expect((await getFolder(ctx, u('m'), made.id)).path.map((c) => c.name)).toEqual(['Design', 'Drafts']);
    await expect(resolveFolderPath(ctx, u('m'), { projectId: 'p1', path: 'a/b/c', createIfMissing: true })).rejects.toBeInstanceOf(InvalidInput);
    // A folder-only member can't address the project.
    await expect(resolveFolderPath(ctx, u('fo'), { projectId: 'p1', path: 'f1', createIfMissing: false })).rejects.toBeInstanceOf(NotFound);
    expect((await resolveFolder(ctx, u('fo'), { entityId: 'e1', folder: 'f1' })).id).toBe('f1');
    await expect(resolveFolder(ctx, u('fv'), { entityId: 'e1', folder: 'f1' })).rejects.toBeInstanceOf(NotFound);
  });
});

describe('access follows location', () => {
  it('publishing into a folder: folder editors may, the folder’s members see it', async () => {
    const { artifact } = await publishArtifact(ctx, u('x'), { entityId: 'e1', folderId: 'f2', title: 'X doc', kind: 'markdown', files: md('x') });
    expect(artifact.project_id).toBe('p1');
    expect(artifact.folder_id).toBe('f2');
    expect(await effectiveRole(ctx, u('m'), A(artifact.id))).toBe('editor');
    await expect(publishArtifact(ctx, u('fv'), { entityId: 'e1', folderId: 'f1s', title: 'n', kind: 'markdown', files: md('n') })).rejects.toBeInstanceOf(Forbidden);
    await expect(publishArtifact(ctx, u('m'), { entityId: 'e1', projectId: 'p2', folderId: 'f1', title: 'n', kind: 'markdown', files: md('n') })).rejects.toBeInstanceOf(InvalidInput);
  });

  it('moving into a folder gives its members access; moving out takes it away', async () => {
    expect(await effectiveRole(ctx, u('fo'), A('a-root'))).toBeNull();
    await moveArtifact(ctx, u('o'), { artifactId: 'a-root', toProjectId: 'p1', toFolderId: 'f1' });
    expect(await effectiveRole(ctx, u('fo'), A('a-root'))).toBe('owner');
    await moveArtifact(ctx, u('o'), { artifactId: 'a-root', toProjectId: 'p1', toFolderId: 'f2' });
    expect(await effectiveRole(ctx, u('fo'), A('a-root'))).toBeNull();
    expect(await effectiveRole(ctx, u('x'), A('a-root'))).toBe('editor');
  });

  it('leaving a folder needs owner on it; landing needs editor on the destination', async () => {
    // m is project editor: not owner of the artifact.
    await expect(moveArtifact(ctx, u('m'), { artifactId: 'a-f1', toProjectId: 'p1', toFolderId: null })).rejects.toBeInstanceOf(Forbidden);
    // fo owns a-f1 (through f1) but has no role at the project root.
    await expect(moveArtifact(ctx, u('fo'), { artifactId: 'a-f1', toProjectId: 'p1', toFolderId: null })).rejects.toBeInstanceOf(NotFound);
    // fo may move it within f1's tree.
    await moveArtifact(ctx, u('fo'), { artifactId: 'a-f1', toProjectId: 'p1', toFolderId: 'f1s' });
    // An artifact owner who is not owner of the folder it sits in can't take it out.
    await seed(ctx.db).share('artifact', 'a-f2', 'm', 'owner');
    await expect(moveArtifact(ctx, u('m'), { artifactId: 'a-f2', toProjectId: 'p1', toFolderId: null })).rejects.toBeInstanceOf(Forbidden);
    await expect(moveArtifact(ctx, u('o'), { artifactId: 'a-f2', toProjectId: null, toFolderId: 'f1' })).rejects.toBeInstanceOf(InvalidInput);
  });

  it('moving to another project clears the folder', async () => {
    await moveArtifact(ctx, u('o'), { artifactId: 'a-f1', toProjectId: 'p2' });
    const r = await ctx.db.selectFrom('artifacts').select(['project_id', 'folder_id']).where('id', '=', 'a-f1').executeTakeFirstOrThrow();
    expect(r).toEqual({ project_id: 'p2', folder_id: null });
    expect(await effectiveRole(ctx, u('fo'), A('a-f1'))).toBeNull();
  });

  it('a folder from another project is refused', async () => {
    await expect(moveArtifact(ctx, u('o'), { artifactId: 'a-root', toProjectId: 'p2', toFolderId: 'f1' })).rejects.toBeInstanceOf(InvalidInput);
  });
});

describe('links between artifacts', () => {
  it('a folder-only viewer follows links to siblings they see, never to the rest of the project', async () => {
    expect(await resolveArtifactLink(ctx, u('fo'), { artifactId: 'a-f1', href: 'a-sub.html' })).toBe('/e/e1/a/a-sub');
    await expect(resolveArtifactLink(ctx, u('fo'), { artifactId: 'a-f1', href: 'a-root.md' })).rejects.toBeInstanceOf(NotFound);
    await expect(resolveArtifactLink(ctx, u('av'), { artifactId: 'a-sub', href: 'a-f1.md' })).rejects.toBeInstanceOf(NotFound);
    expect(await resolveArtifactLink(ctx, u('m'), { artifactId: 'a-sub', href: 'a-root.md' })).toBe('/e/e1/a/a-root');
  });
});

describe('move picker', () => {
  it('offers only places the actor may move to, labelled with visible names only', async () => {
    const o = await moveDestinations(ctx, u('o'), 'a-f1');
    expect(o?.current).toBe('f:f1');
    expect(o?.options.map((x) => x.label)).toEqual(['No project (own sharing)', 'p1', 'p1 / f1', 'p1 / f1 / f1s', 'p1 / f2', 'p2']);
    // fo owns f1 only: stays in f1's tree, never names the project.
    const fo = await moveDestinations(ctx, u('fo'), 'a-f1');
    expect(fo?.options).toEqual([{ value: 'f:f1', label: 'f1' }, { value: 'f:f1s', label: 'f1 / f1s' }]);
    // m (project editor) owns nothing: no picker; nor does a folder viewer.
    expect(await moveDestinations(ctx, u('m'), 'a-f1')).toBeNull();
    expect(await moveDestinations(ctx, u('fv'), 'a-sub')).toBeNull();
    // An artifact-only owner of a hidden project's artifact: nowhere to go.
    await seed(ctx.db).share('artifact', 'a-root', 'av', 'owner');
    expect(await moveDestinations(ctx, u('av'), 'a-root')).toBeNull();
    expect(parseDestination('f:f1')).toEqual({ toFolderId: 'f1' });
    expect(parseDestination('p:p1')).toEqual({ toProjectId: 'p1', toFolderId: null });
    expect(parseDestination('')).toEqual({ toProjectId: null, toFolderId: null });
  });

  it('every offered destination is accepted by moveArtifact', async () => {
    for (const user of ['o', 'fo']) {
      const d = (await moveDestinations(ctx, u(user), 'a-f1'))!;
      for (const opt of d.options) await moveArtifact(ctx, u(user), { artifactId: 'a-f1', ...parseDestination(opt.value) }).then(
        () => moveArtifact(ctx, u('root'), { artifactId: 'a-f1', toFolderId: 'f1' }), // back for the next try
      );
    }
  });
});

describe('deleting folders', () => {
  it('needs owner on the folder; takes subfolders and artifacts; restore brings the batch back', async () => {
    await expect(deleteFolder(ctx, u('m'), 'f1')).rejects.toBeInstanceOf(Forbidden);
    await deleteArtifact(ctx, u('o'), 'a-sub'); // deleted on its own before the folder
    expect(await deleteFolder(ctx, u('fo'), 'f1')).toEqual({ artifacts: 1, folders: 2 });
    await expect(getFolder(ctx, u('m'), 'f1s')).rejects.toBeInstanceOf(NotFound);
    expect((await listArtifacts(ctx, u('m'), { entityId: 'e1' })).map((a) => a.id).sort()).toEqual(['a-f2', 'a-root']);
    // The batch shows as one folder in the trash; its artifacts don't show one by one.
    expect((await listDeletedFolders(ctx, u('fo'), { entityId: 'e1' })).map((f) => [f.id, f.artifacts])).toEqual([['f1', 1]]);
    expect((await listDeletedArtifacts(ctx, u('o'), { entityId: 'e1' })).map((a) => a.id)).toEqual(['a-sub']);
    // Restoring an artifact alone while its folder is deleted is refused.
    await expect(restoreArtifact(ctx, u('o'), 'a-sub')).rejects.toBeInstanceOf(Conflict);
    await expect(restoreFolder(ctx, u('fo'), 'f1s')).rejects.toBeInstanceOf(Conflict); // went with its parent
    await restoreFolder(ctx, u('fo'), 'f1');
    expect((await listArtifacts(ctx, u('fo'), { entityId: 'e1' })).map((a) => a.id)).toEqual(['a-f1']); // a-sub stays deleted
    expect((await getFolder(ctx, u('fo'), 'f1s')).id).toBe('f1s');
    await restoreArtifact(ctx, u('o'), 'a-sub');
    expect(await effectiveRole(ctx, u('fv'), A('a-sub'))).toBe('viewer');
  });

  it('no publish or move lands in a deleted folder', async () => {
    await deleteFolder(ctx, u('o'), 'f2');
    await expect(publishArtifact(ctx, u('m'), { entityId: 'e1', folderId: 'f2', title: 'n', kind: 'markdown', files: md('n') })).rejects.toBeInstanceOf(NotFound);
    await expect(moveArtifact(ctx, u('o'), { artifactId: 'a-root', toProjectId: 'p1', toFolderId: 'f2' })).rejects.toBeInstanceOf(NotFound);
    await expect(createFolder(ctx, u('o'), { parentId: 'f2', name: 'n' })).rejects.toBeInstanceOf(NotFound);
  });

  it('GC purges folders past the window with their shares, after their artifacts', async () => {
    await deleteFolder(ctx, u('o'), 'f1');
    await runGc(ctx, Date.now() + 31 * 86_400_000);
    expect(await ctx.db.selectFrom('folders').select('id').where('id', 'in', ['f1', 'f1s']).execute()).toEqual([]);
    expect(await ctx.db.selectFrom('artifacts').select('id').where('id', 'in', ['a-f1', 'a-sub']).execute()).toEqual([]);
    expect(await ctx.db.selectFrom('share_members').select('user_id').where('target_type', '=', 'folder').where('target_id', 'in', ['f1', 'f1s']).execute()).toEqual([]);
    expect((await ctx.db.selectFrom('folders').select('id').execute()).map((r) => r.id)).toEqual(['f2']);
  });

  it('audit labels and names the folder', async () => {
    await renameFolder(ctx, u('o'), { folderId: 'f2', name: 'Two' });
    const { rows } = await listAudit(ctx, u('root'), { kind: 'entity', entityId: 'e1' }, { group: 'projects' });
    expect(rows[0]).toMatchObject({ action: 'folder.renamed', label: 'Renamed folder', target: { type: 'folder', name: 'Two', href: '/e/e1/f/f2' } });
  });
});

describe('sharing folders', () => {
  it('folder owners share it; folders need no owner of their own', async () => {
    await setShareMember(ctx, u('fo'), F('f1'), 'm', 'viewer');
    await setShareMember(ctx, u('fo'), F('f1'), 'fo', 'viewer'); // no last-owner rule: the project's owners stay above
    expect(await effectiveRole(ctx, u('fo'), F('f1'))).toBe('viewer');
    await expect(setShareMember(ctx, u('fv'), F('f1s'), 'm', 'viewer')).rejects.toBeInstanceOf(Forbidden);
  });

  it('a folder invite grants the folder only', async () => {
    const { url } = await createInvite(ctx, u('fo'), { email: 'stranger@x.com', scope: 'folder', targetId: 'f1', role: 'commenter' });
    await acceptInvite(ctx, 'stranger', url.split('/invite/')[1]);
    expect(await effectiveRole(ctx, u('stranger'), A('a-sub'))).toBe('commenter');
    expect(await effectiveRole(ctx, u('stranger'), P('p1'))).toBeNull();
  });
});
