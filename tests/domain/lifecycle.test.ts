import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '@/domain/ctx';
import { deleteArtifact, getArtifact, listArtifacts, listDeletedArtifacts, moveArtifact, publishArtifact, restoreArtifact, type FileInput } from '@/domain/artifacts';
import { effectiveRole } from '@/domain/access';
import { Forbidden, InvalidInput, NotFound } from '@/domain/errors';
import { runGc } from '@/jobs/gc';
import { createInvite } from '@/domain/invites';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let blobDir: string;
let cleanup: () => Promise<void>;
const f = (body: string): FileInput[] => [{ path: 'index.html', content: body, encoding: 'utf8' }];
const DAY = 86_400_000;

beforeEach(async () => {
  ({ ctx, cleanup, blobDir } = await testCtx());
  const s = seed(ctx.db);
  for (const u of ['own', 'ed', 'v', 'ea', 'out']) await s.user(u);
  await s.entity('e1', 'own');
  await s.entity('e2', 'own');
  for (const u of ['own', 'ed', 'v']) await s.member('e1', u);
  await s.member('e1', 'ea', 'admin');
  await s.project('p1', 'e1', 'own');
  await s.project('p2', 'e1', 'own');
  await s.project('px', 'e2', 'own');
  await s.share('project', 'p1', 'own', 'owner');
  await s.share('project', 'p1', 'ed', 'editor');
  await s.share('project', 'p1', 'v', 'viewer');
  await s.share('project', 'p2', 'ed', 'editor');
  await s.share('project', 'px', 'own', 'owner');
});
afterEach(async () => cleanup());

const inProject = async (body = 'a') => (await publishArtifact(ctx, { userId: 'ed' }, { entityId: 'e1', projectId: 'p1', title: body, kind: 'html', files: f(body) })).artifact.id;
const age = (id: string, days: number) => ctx.db.updateTable('artifacts').set({ deleted_at: new Date(Date.now() - days * DAY).toISOString() }).where('id', '=', id).execute();
const blobCount = (d = blobDir): number => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? blobCount(path.join(d, e.name)) : 1), 0) : 0);

describe('delete / restore', () => {
  it('the deleted list matches effectiveRole(owner) for every user and token kind (batched check)', async () => {
    const inP1 = await inProject('in-p1');
    const loose = (await publishArtifact(ctx, { userId: 'ed' }, { entityId: 'e1', title: 'loose', kind: 'html', files: f('l') })).artifact.id;
    const inP2 = (await publishArtifact(ctx, { userId: 'ed' }, { entityId: 'e1', projectId: 'p2', title: 'p2', kind: 'html', files: f('p') })).artifact.id;
    for (const id of [inP1, loose, inP2]) await deleteArtifact(ctx, { userId: 'ea' }, id);
    await ctx.db.updateTable('users').set({ status: 'deactivated' }).where('id', '=', 'out').execute();
    const actors = [
      ...['own', 'ed', 'v', 'ea', 'out'].map((u) => ({ userId: u })),
      { userId: 'ea', tokenId: 't', tokenScope: 'read' as const },
      { userId: 'ea', tokenId: 't', tokenScope: 'write' as const, tokenProjectId: 'p1' },
      { userId: 'ed', tokenId: 't', tokenScope: 'write' as const, tokenEntityId: 'e2' },
    ];
    for (const actor of actors) {
      const expected: string[] = [];
      for (const id of [inP1, loose, inP2]) if ((await effectiveRole(ctx, actor, { type: 'artifact', id }, { includeDeleted: true })) === 'owner') expected.push(id);
      const got = (await listDeletedArtifacts(ctx, actor, { entityId: 'e1' })).map((a) => a.id);
      expect(got.sort(), JSON.stringify(actor)).toEqual(expected.sort());
    }
  });


  it('delete hides from list, get, and access checks', async () => {
    const id = await inProject();
    await deleteArtifact(ctx, { userId: 'own' }, id);
    await expect(getArtifact(ctx, { userId: 'own' }, { artifactId: id })).rejects.toBeInstanceOf(NotFound);
    expect(await listArtifacts(ctx, { userId: 'own' }, { entityId: 'e1' })).toEqual([]);
    expect(await effectiveRole(ctx, { userId: 'own' }, { type: 'artifact', id })).toBeNull();
  });

  it('editor cannot delete (Forbidden); viewer cannot either', async () => {
    const id = await inProject();
    await expect(deleteArtifact(ctx, { userId: 'ed' }, id)).rejects.toBeInstanceOf(Forbidden);
    await expect(deleteArtifact(ctx, { userId: 'v' }, id)).rejects.toBeInstanceOf(Forbidden);
  });

  it('restore within 30 days works, after → NotFound', async () => {
    const id = await inProject();
    await deleteArtifact(ctx, { userId: 'own' }, id);
    expect((await listDeletedArtifacts(ctx, { userId: 'ea' }, { entityId: 'e1' })).map((a) => a.id)).toEqual([id]);
    expect(await listDeletedArtifacts(ctx, { userId: 'v' }, { entityId: 'e1' })).toEqual([]);
    await restoreArtifact(ctx, { userId: 'ea' }, id);
    expect((await getArtifact(ctx, { userId: 'v' }, { artifactId: id })).artifact.deleted_at).toBeNull();

    await deleteArtifact(ctx, { userId: 'own' }, id);
    await age(id, 31);
    await expect(restoreArtifact(ctx, { userId: 'own' }, id)).rejects.toBeInstanceOf(NotFound);
  });

  it('non-owner cannot restore; stranger gets NotFound', async () => {
    const id = await inProject();
    await deleteArtifact(ctx, { userId: 'own' }, id);
    await expect(restoreArtifact(ctx, { userId: 'ed' }, id)).rejects.toBeInstanceOf(Forbidden);
    await expect(restoreArtifact(ctx, { userId: 'out' }, id)).rejects.toBeInstanceOf(NotFound);
  });

  it('writes artifact.deleted / artifact.restored audit', async () => {
    const id = await inProject();
    await deleteArtifact(ctx, { userId: 'own' }, id);
    await restoreArtifact(ctx, { userId: 'own' }, id);
    const actions = (await ctx.db.selectFrom('audit_events').select('action').where('target_id', '=', id).orderBy('at').execute()).map((r) => r.action);
    expect(actions).toEqual(['artifact.published', 'artifact.deleted', 'artifact.restored']);
  });
});

describe('move', () => {
  it('move loose→project keeps own shares and adds project access', async () => {
    const { artifact } = await publishArtifact(ctx, { userId: 'ed' }, { entityId: 'e1', title: 'loose', kind: 'html', files: f('l') });
    await seed(ctx.db).share('artifact', artifact.id, 'out', 'viewer');
    await moveArtifact(ctx, { userId: 'ed' }, { artifactId: artifact.id, toProjectId: 'p2' });
    expect(await effectiveRole(ctx, { userId: 'out' }, { type: 'artifact', id: artifact.id })).toBe('viewer');
    expect(await effectiveRole(ctx, { userId: 'ed' }, { type: 'artifact', id: artifact.id })).toBe('owner'); // own owner share kept
  });

  it('project→loose keeps artifact shares and upgrades an existing creator share to owner', async () => {
    const id = await inProject();
    const s = seed(ctx.db);
    await s.share('artifact', id, 'out', 'commenter');
    await s.share('artifact', id, 'ed', 'viewer');
    await moveArtifact(ctx, { userId: 'own' }, { artifactId: id, toProjectId: null });
    expect(await effectiveRole(ctx, { userId: 'out' }, { type: 'artifact', id })).toBe('commenter');
    expect(await effectiveRole(ctx, { userId: 'ed' }, { type: 'artifact', id })).toBe('owner');
  });

  it('an artifact-level owner who is not project owner cannot move it out of the project', async () => {
    const id = await inProject();
    await seed(ctx.db).share('artifact', id, 'v', 'owner');
    await expect(moveArtifact(ctx, { userId: 'v' }, { artifactId: id, toProjectId: null })).rejects.toBeInstanceOf(Forbidden);
    await seed(ctx.db).share('project', 'p2', 'v', 'editor');
    await expect(moveArtifact(ctx, { userId: 'v' }, { artifactId: id, toProjectId: 'p2' })).rejects.toBeInstanceOf(Forbidden);
  });

  it('move needs editor on target', async () => {
    const { artifact } = await publishArtifact(ctx, { userId: 'v' }, { entityId: 'e1', title: 'loose', kind: 'html', files: f('l') });
    await expect(moveArtifact(ctx, { userId: 'v' }, { artifactId: artifact.id, toProjectId: 'p1' })).rejects.toBeInstanceOf(Forbidden);
    await expect(moveArtifact(ctx, { userId: 'v' }, { artifactId: artifact.id, toProjectId: 'p2' })).rejects.toBeInstanceOf(NotFound);
  });

  it('move across entities → InvalidInput', async () => {
    const id = await inProject();
    await expect(moveArtifact(ctx, { userId: 'own' }, { artifactId: id, toProjectId: 'px' })).rejects.toBeInstanceOf(InvalidInput);
  });

  it('project→loose makes creator owner (needs owner on project)', async () => {
    const id = await inProject();
    await expect(moveArtifact(ctx, { userId: 'ed' }, { artifactId: id, toProjectId: null })).rejects.toBeInstanceOf(Forbidden);
    await moveArtifact(ctx, { userId: 'own' }, { artifactId: id, toProjectId: null });
    expect(await effectiveRole(ctx, { userId: 'ed' }, { type: 'artifact', id })).toBe('owner'); // creator
    expect(await effectiveRole(ctx, { userId: 'v' }, { type: 'artifact', id })).toBeNull();
    const audit = await ctx.db.selectFrom('audit_events').select('action').where('target_id', '=', id).where('action', '=', 'artifact.moved').execute();
    expect(audit).toHaveLength(1);
  });

  it('project→loose when the creator is no longer an entity member makes the mover owner', async () => {
    const id = await inProject();
    await ctx.db.deleteFrom('entity_members').where('entity_id', '=', 'e1').where('user_id', '=', 'ed').execute();
    await moveArtifact(ctx, { userId: 'own' }, { artifactId: id, toProjectId: null });
    expect(await effectiveRole(ctx, { userId: 'ed' }, { type: 'artifact', id })).toBeNull();
    expect(await effectiveRole(ctx, { userId: 'own' }, { type: 'artifact', id })).toBe('owner');
  });

  it('project→loose with inactive creator makes the mover owner', async () => {
    const id = await inProject();
    await ctx.db.updateTable('users').set({ status: 'deactivated' }).where('id', '=', 'ed').execute();
    await moveArtifact(ctx, { userId: 'own' }, { artifactId: id, toProjectId: null });
    expect(await effectiveRole(ctx, { userId: 'own' }, { type: 'artifact', id })).toBe('owner');
  });
});

describe('gc', () => {
  it('purges old deleted artifacts and their unreferenced blobs; keeps shared and fresh blobs', async () => {
    const shared = 'shared body';
    const keep = await inProject(shared);
    const gone = (await publishArtifact(ctx, { userId: 'ed' }, { entityId: 'e1', projectId: 'p1', title: 'gone', kind: 'html', files: [
      { path: 'index.html', content: shared, encoding: 'utf8' }, { path: 'only.css', content: 'only-here', encoding: 'utf8' },
    ] })).artifact.id;
    const recent = await inProject('recently deleted');
    await createInvite(ctx, { userId: 'own' }, { email: 'later@x.com', scope: 'artifact', targetId: gone, role: 'viewer' });
    await deleteArtifact(ctx, { userId: 'own' }, gone);
    await deleteArtifact(ctx, { userId: 'own' }, recent);
    await age(gone, 31);
    await age(recent, 5);
    const orphanSha = await ctx.blobs.put(new TextEncoder().encode('uploaded but never committed'));
    expect(blobCount()).toBe(4);

    // Blobs are only collected when older than 1 h: run "2 hours later".
    const res = await runGc(ctx, Date.now() + 2 * 3600_000);
    expect(res).toEqual({ purgedArtifacts: 1, purgedFolders: 0, deletedBlobs: 2, prunedAuditEvents: 0 }); // only.css + orphan
    expect(await ctx.db.selectFrom('artifacts').select('id').where('id', '=', gone).executeTakeFirst()).toBeUndefined();
    expect(await ctx.db.selectFrom('invites').select('id').where('target_id', '=', gone).execute()).toEqual([]); // no FK: purged by hand
    expect(await ctx.blobs.has(orphanSha)).toBe(false);
    expect((await getArtifact(ctx, { userId: 'v' }, { artifactId: keep })).files).toHaveLength(1);
    expect(await ctx.db.selectFrom('artifacts').select('id').where('id', '=', recent).executeTakeFirst()).toBeTruthy();
    expect(blobCount()).toBe(2);
  });

  it('keeps unreferenced blobs newer than 1 h (in-flight uploads)', async () => {
    await ctx.blobs.put(new TextEncoder().encode('in flight'));
    expect((await runGc(ctx)).deletedBlobs).toBe(0);
    expect(blobCount()).toBe(1);
  });

  it('re-uploading an old orphan blob refreshes it so GC keeps it', async () => {
    const bytes = new TextEncoder().encode('old orphan re-uploaded');
    const sha = await ctx.blobs.put(bytes);
    const file = path.join(blobDir, sha.slice(0, 2), sha);
    const twoHoursAgo = new Date(Date.now() - 2 * 3600_000);
    fs.utimesSync(file, twoHoursAgo, twoHoursAgo);
    await ctx.blobs.put(bytes); // a new upload of the same content, not yet committed
    expect((await runGc(ctx)).deletedBlobs).toBe(0);
    expect(await ctx.blobs.has(sha)).toBe(true);
  });

  it('drops dead sessions and reset/verify links; keeps live ones', async () => {
    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    const user = (await ctx.db.selectFrom('users').select('id').executeTakeFirstOrThrow()).id;
    const sess = (id: string, expires: number, seen: number) => ({ id, user_id: user, token_hash: `h-${id}`, created_at: iso(now - 86_400_000), last_seen_at: iso(seen), expires_at: iso(expires) });
    await ctx.db.insertInto('sessions').values([sess('live', now + 3600_000, now), sess('expired', now - 1, now - 1), sess('idle', now + 3600_000, now - 25 * 3600_000)]).execute();
    const tok = (id: string, expires: number) => ({ id, user_id: user, purpose: 'reset' as const, token_hash: `t-${id}`, expires_at: iso(expires), used_at: null, created_at: iso(now - 7200_000) });
    await ctx.db.insertInto('auth_tokens').values([tok('fresh', now + 600_000), tok('stale', now - 1)]).execute();
    await runGc(ctx, now);
    expect((await ctx.db.selectFrom('sessions').select('id').execute()).map((r) => r.id)).toEqual(['live']);
    expect((await ctx.db.selectFrom('auth_tokens').select('id').execute()).map((r) => r.id)).toEqual(['fresh']);
  });

  it('a purge re-checks deleted_at: an artifact restored after GC listed it is kept', async () => {
    const pub = await publishArtifact(ctx, { userId: 'own' }, { entityId: 'e1', title: 'Back', kind: 'markdown', files: [{ path: 'index.md', content: '# b', encoding: 'utf8' }] });
    await ctx.db.updateTable('artifacts').set({ deleted_at: new Date(Date.now() - 31 * 86_400_000).toISOString() }).where('id', '=', pub.artifact.id).execute();
    // Restored between GC's list and its purge: the restore lands (awaited) just before the purge transaction runs.
    const realTx = ctx.db.transaction.bind(ctx.db);
    let first = true;
    const db = ctx.db as unknown as { transaction: () => unknown };
    db.transaction = () => ({
      execute: async (fn: never) => {
        if (first) { first = false; await ctx.db.updateTable('artifacts').set({ deleted_at: null }).where('id', '=', pub.artifact.id).execute(); }
        return realTx().execute(fn);
      },
    });
    try {
      expect((await runGc(ctx)).purgedArtifacts).toBe(0);
    } finally {
      db.transaction = realTx;
    }
    expect(await ctx.db.selectFrom('artifacts').select('id').where('id', '=', pub.artifact.id).executeTakeFirst()).toBeTruthy();
  });
});
