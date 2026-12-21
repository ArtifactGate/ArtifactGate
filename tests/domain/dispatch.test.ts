import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApiToken } from '@/auth/tokens';
import type { Ctx } from '@/domain/ctx';
import { deleteArtifact, publishArtifact, updateArtifact } from '@/domain/artifacts';
import { addComment, replyComment, setResolved } from '@/domain/comments';
import {
  cancelDispatch, claimDispatch, claimableFeedback, completeDispatch, countPendingDispatches, enqueueDispatch, listDispatches, pendingDispatchesForArtifact,
} from '@/domain/dispatch';
import { artifactsAtLeast, effectiveRole, roleAtLeast, type Role } from '@/domain/access';
import { Conflict, Forbidden, InvalidInput, NotFound } from '@/domain/errors';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
let artId: string;
let art2Id: string;

const owner = { userId: 'owner' };
const editor = { userId: 'editor' };
const commenter = { userId: 'commenter' };
const viewer = { userId: 'viewer' };
const stranger = { userId: 'stranger' };

const html = (s: string) => [{ path: 'index.html', content: `<p>${s}</p>`, encoding: 'utf8' as const }];

beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  for (const id of ['owner', 'editor', 'commenter', 'viewer', 'stranger']) await s.user(id);
  await s.entity('e1', 'owner');
  await s.entity('e2', 'owner');
  await s.project('p1', 'e1', 'owner');
  await s.project('p2', 'e1', 'owner');
  await s.share('project', 'p1', 'owner', 'owner');
  await s.share('project', 'p1', 'editor', 'editor');
  await s.share('project', 'p1', 'commenter', 'commenter');
  await s.share('project', 'p1', 'viewer', 'viewer');
  await s.share('project', 'p2', 'owner', 'owner');
  await s.share('project', 'p2', 'editor', 'editor');
  artId = (await publishArtifact(ctx, owner, { entityId: 'e1', projectId: 'p1', title: 'Spec', kind: 'html', files: html('hello world') })).artifact.id;
  art2Id = (await publishArtifact(ctx, owner, { entityId: 'e1', projectId: 'p2', title: 'Other', kind: 'html', files: html('other doc') })).artifact.id;
});
afterEach(async () => cleanup());

describe('feedback dispatch queue', () => {
  it('enqueues thread (normalizing reply ids) & batch, validates input, and prevents duplicate active dispatches', async () => {
    await expect(enqueueDispatch(ctx, commenter, { artifactId: artId })).rejects.toBeInstanceOf(InvalidInput);

    const root = await addComment(ctx, commenter, { artifactId: artId, body: 'Clarify heading', anchor: { file: 'index.html', quote: 'hello' } });
    const reply = await replyComment(ctx, editor, { commentId: root.id, body: 'Agreed' });

    await expect(enqueueDispatch(ctx, commenter, { artifactId: artId, commentId: root.id, note: 'x'.repeat(2001) })).rejects.toBeInstanceOf(InvalidInput);

    const single = await enqueueDispatch(ctx, commenter, { artifactId: artId, commentId: reply.id, note: '  Please tighten CTA  ', now: 1_000_000 });
    expect(single).toMatchObject({
      status: 'queued',
      artifactId: artId,
      commentId: root.id,
      note: 'Please tighten CTA',
      version: 1,
      createdBy: { id: 'commenter' },
    });

    // Duplicate single-thread enqueue (including concurrent callers) throws Conflict.
    const dupRace = await Promise.allSettled([
      enqueueDispatch(ctx, editor, { artifactId: artId, commentId: root.id }),
      enqueueDispatch(ctx, commenter, { artifactId: artId, commentId: root.id }),
    ]);
    expect(dupRace.every((r) => r.status === 'rejected' && r.reason instanceof Conflict)).toBe(true);

    // Batch open-threads dispatch sits alongside single-thread dispatch, but rejects duplicates.
    const batch = await enqueueDispatch(ctx, editor, { artifactId: artId, now: 1_001_000 });
    expect(batch.commentId).toBeNull();
    await expect(enqueueDispatch(ctx, commenter, { artifactId: artId })).rejects.toBeInstanceOf(Conflict);

    // Resolved threads cannot be dispatched.
    const root2 = await addComment(ctx, commenter, { artifactId: artId, body: 'Done thread' });
    await setResolved(ctx, commenter, { commentId: root2.id, resolved: true });
    await expect(enqueueDispatch(ctx, commenter, { artifactId: artId, commentId: root2.id })).rejects.toBeInstanceOf(InvalidInput);

    // Re-enqueuing is allowed after cancel.
    await cancelDispatch(ctx, commenter, single.id);
    const again = await enqueueDispatch(ctx, commenter, { artifactId: artId, commentId: root.id, now: 1_002_000 });
    expect(again.id).not.toBe(single.id);
    expect(again.status).toBe('queued');
  });

  it('enforces RBAC, zero existence leaks, token narrowing, and cancel rules', async () => {
    const c = await addComment(ctx, editor, { artifactId: artId, body: 'Fix typo' });
    await expect(enqueueDispatch(ctx, stranger, { artifactId: artId, commentId: c.id })).rejects.toBeInstanceOf(NotFound);
    await expect(enqueueDispatch(ctx, viewer, { artifactId: artId, commentId: c.id })).rejects.toBeInstanceOf(Forbidden);
    await expect(enqueueDispatch(ctx, { userId: 'commenter', tokenId: 't1', tokenScope: 'read' }, { artifactId: artId, commentId: c.id })).rejects.toBeInstanceOf(Forbidden);

    const d = await enqueueDispatch(ctx, commenter, { artifactId: artId, commentId: c.id });
    const c2 = await addComment(ctx, editor, { artifactId: art2Id, body: 'P2 note' });
    const d2 = await enqueueDispatch(ctx, editor, { artifactId: art2Id, commentId: c2.id });

    // Stranger gets NotFound on cancel/claim/complete/list.
    await expect(cancelDispatch(ctx, stranger, d.id)).rejects.toBeInstanceOf(NotFound);
    await expect(claimDispatch(ctx, stranger, { dispatchId: d.id })).rejects.toBeInstanceOf(NotFound);
    await expect(completeDispatch(ctx, stranger, { dispatchId: d.id })).rejects.toBeInstanceOf(NotFound);
    expect(await listDispatches(ctx, stranger)).toEqual([]);

    // Viewer & commenter cannot claim/complete; viewer cannot cancel; another user with only commenter role cannot cancel editor's dispatch.
    await expect(claimDispatch(ctx, commenter, { dispatchId: d.id })).rejects.toBeInstanceOf(Forbidden);
    await expect(completeDispatch(ctx, commenter, { dispatchId: d.id })).rejects.toBeInstanceOf(Forbidden);
    await expect(cancelDispatch(ctx, viewer, d.id)).rejects.toBeInstanceOf(Forbidden);
    await cancelDispatch(ctx, commenter, d.id); // commenter can cancel their own dispatch
    await expect(cancelDispatch(ctx, commenter, d.id)).rejects.toBeInstanceOf(InvalidInput);

    // Token narrowed to project p1 sees only p1 dispatches, never p2 or e2.
    const d1 = await enqueueDispatch(ctx, commenter, { artifactId: artId, commentId: c.id });
    const p1Tok = { userId: 'editor', tokenId: 'tp1', tokenScope: 'write' as const, tokenEntityId: 'e1', tokenProjectId: 'p1' };
    expect((await listDispatches(ctx, p1Tok)).map((x) => x.id)).toEqual([d1.id]);
    await expect(claimDispatch(ctx, p1Tok, { dispatchId: d2.id })).rejects.toBeInstanceOf(NotFound);

    // Owner/editor can cancel someone else's dispatch.
    await cancelDispatch(ctx, editor, d1.id);
    expect(await countPendingDispatches(ctx, artId)).toBe(0);
  });

  it('claims atomically under contention, pops FIFO queue, re-claims expired leases, and completes cleanly', async () => {
    const c1 = await addComment(ctx, commenter, { artifactId: artId, body: 'First' });
    const c2 = await addComment(ctx, commenter, { artifactId: artId, body: 'Second' });
    const d1 = await enqueueDispatch(ctx, commenter, { artifactId: artId, commentId: c1.id, now: 1_000_000 });
    const d2 = await enqueueDispatch(ctx, commenter, { artifactId: artId, commentId: c2.id, now: 1_001_000 });

    // 10 concurrent claims on d1: exactly 1 succeeds, 9 get Conflict.
    const tokens = await Promise.all(
      Array.from({ length: 10 }, (_, i) => createApiToken(ctx, editor, { name: `worker-${i}`, scope: 'write' })),
    );
    const race = await Promise.allSettled(
      tokens.map((t) => claimDispatch(ctx, { userId: 'editor', tokenId: t.id }, { dispatchId: d1.id, leaseSeconds: 120, now: 1_002_000 })),
    );
    expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(race.filter((r) => r.status === 'rejected' && r.reason instanceof Conflict)).toHaveLength(9);

    // Concurrent FIFO pop claims remaining queued d2 while second caller sees empty queue (null).
    const popRace = await Promise.all([
      claimDispatch(ctx, editor, { artifactId: artId, leaseSeconds: 120, now: 1_003_000 }),
      claimDispatch(ctx, owner, { artifactId: artId, leaseSeconds: 120, now: 1_003_000 }),
    ]);
    const wonPop = popRace.filter((r): r is NonNullable<typeof r> => r !== null);
    expect(wonPop).toHaveLength(1);
    expect(wonPop[0].dispatch.id).toBe(d2.id);
    expect(wonPop[0].threads).toHaveLength(1);
    expect(wonPop[0].threads[0].root.bodyText).toBe('Second');

    // Before lease expiry: status is claimed; non-owner other user cannot complete; expired lease reverts to queued.
    await expect(completeDispatch(ctx, { userId: 'editor2' }, { dispatchId: d1.id })).rejects.toBeInstanceOf(NotFound);
    const s = seed(ctx.db);
    await s.user('editor2');
    await s.share('project', 'p1', 'editor2', 'editor');
    await expect(completeDispatch(ctx, { userId: 'editor2' }, { dispatchId: d1.id, now: 1_050_000 })).rejects.toBeInstanceOf(Conflict);

    const expiredList = await listDispatches(ctx, editor, { status: 'queued', now: 1_200_000 });
    expect(expiredList.map((x) => [x.id, x.status])).toEqual([
      [d1.id, 'queued'],
      [d2.id, 'queued'],
    ]);
    expect((await pendingDispatchesForArtifact(ctx, commenter, artId, 1_200_000)).map((x) => x.status)).toEqual(['queued', 'queued']);

    // Expired d1 is reclaimable and completable with a valid resolvedVersion.
    const reclaimed = await claimDispatch(ctx, { userId: 'editor2' }, { dispatchId: d1.id, leaseSeconds: 300, now: 1_200_000 });
    expect(reclaimed?.dispatch.status).toBe('claimed');
    const v2 = await updateArtifact(ctx, editor, { artifactId: artId, files: html('updated text'), message: 'fix' });
    await expect(completeDispatch(ctx, { userId: 'editor2' }, { dispatchId: d1.id, resolvedVersion: 99, now: 1_201_000 })).rejects.toBeInstanceOf(InvalidInput);

    const done = await completeDispatch(ctx, { userId: 'editor2' }, { dispatchId: d1.id, summary: 'Updated copy', resolvedVersion: v2.number, now: 1_201_000 });
    expect(done).toMatchObject({ status: 'done', summary: 'Updated copy', resolvedVersion: 2, leaseExpiresAt: null });

    const auditActions = (await ctx.db.selectFrom('audit_events').select('action').where('action', 'like', 'dispatch.%').execute()).map((r) => r.action);
    expect(auditActions).toEqual(expect.arrayContaining(['dispatch.queued', 'dispatch.claimed', 'dispatch.completed']));

    // Soft-deleting hides dispatches.
    await deleteArtifact(ctx, owner, artId);
    expect(await listDispatches(ctx, owner, { status: 'all' })).toEqual([]);
    await expect(claimDispatch(ctx, owner, { dispatchId: d2.id })).rejects.toBeInstanceOf(NotFound);
  });

  it('redacts hidden project slugs for artifact-only collaborators inside a project', async () => {
    await seed(ctx.db).share('artifact', art2Id, 'commenter', 'editor');
    const c = await addComment(ctx, commenter, { artifactId: art2Id, body: 'Update summary' });
    const queued = await enqueueDispatch(ctx, commenter, { artifactId: art2Id, commentId: c.id });
    expect(queued.projectSlug).toBeNull();

    const listed = await listDispatches(ctx, commenter, { artifactId: art2Id });
    expect(listed.map((d) => [d.id, d.projectSlug])).toEqual([[queued.id, null]]);
    expect(await listDispatches(ctx, commenter, { projectId: 'p2' })).toEqual([]);

    const claimed = await claimDispatch(ctx, commenter, { dispatchId: queued.id });
    expect(claimed?.dispatch.projectSlug).toBeNull();
    const done = await completeDispatch(ctx, commenter, { dispatchId: queued.id });
    expect(done.projectSlug).toBeNull();

    // Project members still see the project slug.
    expect((await listDispatches(ctx, editor, { artifactId: art2Id, status: 'done' }))[0].projectSlug).toBe('p2');
  });

  it('claimable feedback reads the queue, not every visible artifact: older items the agent cannot edit are skipped page by page', async () => {
    await seed(ctx.db).project('p3', 'e1', 'owner'); // editor has no role here
    await seed(ctx.db).share('project', 'p3', 'owner', 'owner');
    const hidden = (await publishArtifact(ctx, owner, { entityId: 'e1', projectId: 'p3', title: 'Hidden', kind: 'html', files: html('h') })).artifact.id;
    const ver = async (id: string) => (await ctx.db.selectFrom('artifacts').select('current_version_id').where('id', '=', id).executeTakeFirstOrThrow()).current_version_id!;
    const [hv, av] = [await ver(hidden), await ver(artId)];
    const row = (i: number, artifact: string, version: string) => ({
      id: `d${String(i).padStart(4, '0')}`, entity_id: 'e1', artifact_id: artifact, version_id: version, comment_id: null, note: null, status: 'queued' as const,
      created_by: 'owner', claimed_by_user: null, claimed_by_token: null, lease_expires_at: null, summary: null, resolved_version: null,
      created_at: new Date(1_000_000 + i).toISOString(), updated_at: new Date(1_000_000 + i).toISOString(), completed_at: null,
    });
    // 450 older items the editor can't touch (past two scan pages), then two of theirs.
    for (let i = 0; i < 450; i += 150) await ctx.db.insertInto('feedback_dispatches').values(Array.from({ length: 150 }, (_, j) => row(i + j, hidden, hv))).execute();
    await ctx.db.insertInto('feedback_dispatches').values([row(500, artId, av), row(501, artId, av)]).execute();
    expect(await claimableFeedback(ctx, editor, 2_000_000)).toEqual({ count: 2, oldest: new Date(1_000_500).toISOString(), more: false });
    expect((await claimableFeedback(ctx, owner, 2_000_000)).count).toBe(100);
    expect((await claimableFeedback(ctx, owner, 2_000_000)).more).toBe(true);
    expect((await claimableFeedback(ctx, { ...editor, tokenId: 't', tokenScope: 'read' }, 2_000_000)).count).toBe(0);
    const claimed = await claimDispatch(ctx, editor, { leaseSeconds: 60, now: 2_000_000 });
    expect(claimed?.dispatch.id).toBe('d0500');
  });

  it('artifactsAtLeast agrees with effectiveRole for every role, token narrowing and scope', async () => {
    const rows = await ctx.db.selectFrom('artifacts').select(['id', 'entity_id', 'project_id']).execute();
    const actors = [owner, editor, commenter, viewer, stranger, { userId: 'editor', tokenId: 't', tokenScope: 'read' as const },
      { userId: 'editor', tokenId: 't', tokenProjectId: 'p2' }, { userId: 'owner', tokenId: 't', tokenEntityId: 'e2' }];
    for (const a of actors) {
      for (const min of ['viewer', 'commenter', 'editor', 'owner'] as Role[]) {
        const batch = await artifactsAtLeast(ctx, a, rows, min);
        for (const r of rows) expect(batch.has(r.id), `${JSON.stringify(a)} ${min} ${r.id}`).toBe(roleAtLeast(await effectiveRole(ctx, a, { type: 'artifact', id: r.id }), min));
      }
    }
  });
});
