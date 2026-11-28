import crypto from 'node:crypto';
import type { FeedbackDispatchesTable } from '@/db/types';
import { artifactsAtLeast, requireRole, roleAtLeast, visibleProjectId } from './access';
import { getArtifact, listArtifacts } from './artifacts';
import { recordAudit } from './audit';
import { listThreads, type Thread } from './comments';
import type { Actor, Ctx } from './ctx';
import { Conflict, Forbidden, InvalidInput, NotFound } from './errors';

export type DispatchStatus = FeedbackDispatchesTable['status'];
export type DispatchFilterStatus = 'pending' | 'queued' | 'claimed' | 'done' | 'canceled' | 'all';

export type DispatchItem = {
  id: string;
  status: DispatchStatus;
  entityId: string;
  entitySlug: string;
  projectSlug: string | null;
  artifactId: string;
  artifactSlug: string;
  artifactTitle: string;
  version: number;
  commentId: string | null;
  note: string | null;
  createdBy: { id: string; name: string };
  claimedByUser: string | null;
  leaseExpiresAt: string | null;
  summary: string | null;
  resolvedVersion: number | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
};

export type ClaimedDispatch = { dispatch: DispatchItem; threads: Thread[] };

export type ArtifactPendingDispatch = {
  id: string;
  status: 'queued' | 'claimed';
  commentId: string | null;
  note: string | null;
  createdBy: string;
  createdAt: string;
  leaseExpiresAt: string | null;
  canCancel: boolean;
};

const DEFAULT_LEASE_SEC = 600;
const MIN_LEASE_SEC = 60;
const MAX_LEASE_SEC = 3600;
const MAX_NOTE = 2000;

function trimOptionalText(raw: string | null | undefined, field: string): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed.length > MAX_NOTE) throw new InvalidInput(`${field} must be at most ${MAX_NOTE} characters`, field);
  return trimmed || null;
}

/** Expired 'claimed' rows revert cleanly to 'queued' at read time so agents see accurate availability. */
export function effectiveDispatchStatus(status: DispatchStatus, leaseExpiresAt: string | null, nowIso: string): DispatchStatus {
  if (status === 'claimed' && leaseExpiresAt !== null && leaseExpiresAt <= nowIso) return 'queued';
  return status;
}

async function queryDispatchRows(ctx: Ctx, actor: Actor, where: { id?: string; artifactIds?: string[]; status?: DispatchFilterStatus; nowIso: string; limit: number }): Promise<DispatchItem[]> {
  let q = ctx.db.selectFrom('feedback_dispatches as d')
    .innerJoin('artifacts as a', 'a.id', 'd.artifact_id')
    .innerJoin('entities as e', 'e.id', 'd.entity_id')
    .innerJoin('versions as v', 'v.id', 'd.version_id')
    .innerJoin('users as u', 'u.id', 'd.created_by')
    .leftJoin('projects as p', 'p.id', 'a.project_id')
    .select([
      'd.id', 'd.status', 'd.entity_id', 'e.slug as entitySlug', 'a.project_id as projectId', 'p.slug as projectSlug',
      'd.artifact_id', 'a.slug as artifactSlug', 'a.title as artifactTitle', 'v.number as version',
      'd.comment_id', 'd.note', 'd.created_by', 'u.name as createdByName', 'd.claimed_by_user',
      'd.lease_expires_at', 'd.summary', 'd.resolved_version', 'd.created_at', 'd.updated_at', 'd.completed_at',
    ])
    .where('a.deleted_at', 'is', null);

  if (where.id) q = q.where('d.id', '=', where.id);
  if (where.artifactIds) q = q.where('d.artifact_id', 'in', where.artifactIds);

  switch (where.status ?? 'pending') {
    case 'pending':
      q = q.where('d.status', 'in', ['queued', 'claimed']);
      break;
    case 'queued':
      q = q.where((eb) => eb.or([
        eb('d.status', '=', 'queued'),
        eb.and([eb('d.status', '=', 'claimed'), eb('d.lease_expires_at', '<=', where.nowIso)]),
      ]));
      break;
    case 'claimed':
      q = q.where('d.status', '=', 'claimed').where('d.lease_expires_at', '>', where.nowIso);
      break;
    case 'done':
      q = q.where('d.status', '=', 'done');
      break;
    case 'canceled':
      q = q.where('d.status', '=', 'canceled');
      break;
    case 'all':
      break;
  }

  const fifo = where.status === 'pending' || where.status === 'queued' || !where.status;
  q = q.orderBy('d.created_at', fifo ? 'asc' : 'desc').orderBy('d.id', fifo ? 'asc' : 'desc').limit(where.limit);

  const rows = await q.execute();
  const visibleProjects = new Map<string, boolean>();
  for (const r of rows) {
    if (r.projectId && !visibleProjects.has(r.projectId)) {
      visibleProjects.set(r.projectId, (await visibleProjectId(ctx, actor, r.projectId)) !== null);
    }
  }
  return rows.map((r) => {
    const status = effectiveDispatchStatus(r.status, r.lease_expires_at, where.nowIso);
    return {
      id: r.id,
      status,
      entityId: r.entity_id,
      entitySlug: r.entitySlug,
      projectSlug: r.projectId && visibleProjects.get(r.projectId) ? (r.projectSlug ?? null) : null,
      artifactId: r.artifact_id,
      artifactSlug: r.artifactSlug,
      artifactTitle: r.artifactTitle,
      version: Number(r.version),
      commentId: r.comment_id ?? null,
      note: r.note ?? null,
      createdBy: { id: r.created_by, name: r.createdByName },
      claimedByUser: status === 'queued' ? null : (r.claimed_by_user ?? null),
      leaseExpiresAt: status === 'queued' ? null : (r.lease_expires_at ?? null),
      summary: r.summary ?? null,
      resolvedVersion: r.resolved_version === null ? null : Number(r.resolved_version),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      completedAt: r.completed_at ?? null,
    };
  });
}

/** Enqueues either one comment thread or all currently open threads on an artifact for coding agents. */
export async function enqueueDispatch(
  ctx: Ctx, actor: Actor,
  input: { artifactId: string; version?: number; commentId?: string | null; note?: string | null; now?: number },
): Promise<DispatchItem> {
  await requireRole(ctx, actor, { type: 'artifact', id: input.artifactId }, 'commenter');
  const { artifact, version } = await getArtifact(ctx, actor, { artifactId: input.artifactId, version: input.version });
  const note = trimOptionalText(input.note, 'note');

  let rootId: string | null = null;
  if (input.commentId) {
    const c = await ctx.db.selectFrom('comments').selectAll()
      .where('id', '=', input.commentId).where('artifact_id', '=', artifact.id).executeTakeFirst();
    if (!c) throw new NotFound('comment');
    const root = c.parent_id
      ? await ctx.db.selectFrom('comments').selectAll().where('id', '=', c.parent_id).executeTakeFirst()
      : c;
    if (!root) throw new NotFound('comment');
    if (root.resolved_at) throw new InvalidInput('cannot dispatch a resolved comment thread', 'commentId');
    if (root.deleted_at) {
      const reply = await ctx.db.selectFrom('comments').select('id').where('parent_id', '=', root.id).executeTakeFirst();
      if (!reply) throw new NotFound('comment');
    }
    rootId = root.id;
  } else {
    const open = await ctx.db.selectFrom('comments as c')
      .innerJoin('versions as v', 'v.id', 'c.version_id')
      .select('c.id')
      .where('c.artifact_id', '=', artifact.id)
      .where('c.parent_id', 'is', null)
      .where('c.resolved_at', 'is', null)
      .where('c.deleted_at', 'is', null)
      .where('v.number', '<=', version.number)
      .executeTakeFirst();
    if (!open) throw new InvalidInput('no open comment threads to send');
  }

  const nowIso = new Date(input.now ?? Date.now()).toISOString();
  const id = crypto.randomUUID();
  await ctx.db.transaction().execute(async (trx) => {
    // Take a non-key row lock on the artifact (Postgres READ COMMITTED) so concurrent enqueues don't duplicate.
    await trx.updateTable('artifacts').set({ title: artifact.title }).where('id', '=', artifact.id).execute();
    const dup = await trx.selectFrom('feedback_dispatches').select('id')
      .where('artifact_id', '=', artifact.id)
      .where('status', 'in', ['queued', 'claimed'])
      .$if(rootId !== null, (q) => q.where('comment_id', '=', rootId!))
      .$if(rootId === null, (q) => q.where('comment_id', 'is', null))
      .executeTakeFirst();
    if (dup) {
      throw new Conflict(rootId ? 'feedback is already queued for this thread' : 'open threads are already queued for this artifact');
    }
    await trx.insertInto('feedback_dispatches').values({
      id,
      entity_id: artifact.entity_id,
      artifact_id: artifact.id,
      version_id: version.id,
      comment_id: rootId,
      note,
      status: 'queued',
      created_by: actor.userId,
      claimed_by_user: null,
      claimed_by_token: null,
      lease_expires_at: null,
      summary: null,
      resolved_version: null,
      created_at: nowIso,
      updated_at: nowIso,
      completed_at: null,
    }).execute();
    await recordAudit(ctx, {
      actor,
      action: 'dispatch.queued',
      targetType: 'artifact',
      targetId: artifact.id,
      entityId: artifact.entity_id,
      metadata: { dispatchId: id, commentId: rootId, version: version.number },
    }, trx);
  });

  const [item] = await queryDispatchRows(ctx, actor, { id, status: 'all', nowIso, limit: 1 });
  if (!item) throw new NotFound('dispatch');
  return item;
}

/** Cancels a queued or claimed dispatch. Allowed for the sender (commenter+) or an editor/owner on the artifact. */
export async function cancelDispatch(ctx: Ctx, actor: Actor, dispatchId: string): Promise<void> {
  const d = await ctx.db.selectFrom('feedback_dispatches').selectAll().where('id', '=', dispatchId).executeTakeFirst();
  if (!d) throw new NotFound('dispatch');
  const role = await requireRole(ctx, actor, { type: 'artifact', id: d.artifact_id }, 'viewer');
  if (actor.tokenScope === 'read') throw new Forbidden('read-only token');
  const allowed = (d.created_by === actor.userId && roleAtLeast(role, 'commenter')) || roleAtLeast(role, 'editor');
  if (!allowed) throw new Forbidden('only the sender or an editor can cancel this dispatch');

  const nowIso = new Date().toISOString();
  await ctx.db.transaction().execute(async (trx) => {
    const res = await trx.updateTable('feedback_dispatches')
      .set({ status: 'canceled', lease_expires_at: null, updated_at: nowIso, completed_at: nowIso })
      .where('id', '=', d.id)
      .where('status', 'in', ['queued', 'claimed'])
      .executeTakeFirst();
    if (Number(res.numUpdatedRows) !== 1) throw new InvalidInput('dispatch is already finished');
    await recordAudit(ctx, {
      actor,
      action: 'dispatch.canceled',
      targetType: 'artifact',
      targetId: d.artifact_id,
      entityId: d.entity_id,
      metadata: { dispatchId: d.id, commentId: d.comment_id },
    }, trx);
  });
}

/** Lists dispatches on artifacts visible to the actor (no existence leaks, honors token narrowing). */
export async function listDispatches(
  ctx: Ctx, actor: Actor,
  input: { entityId?: string; projectId?: string; artifactId?: string; status?: DispatchFilterStatus; limit?: number; now?: number } = {},
): Promise<DispatchItem[]> {
  let visibleIds: string[];
  if (input.artifactId) {
    await requireRole(ctx, actor, { type: 'artifact', id: input.artifactId }, 'viewer');
    visibleIds = [input.artifactId];
  } else {
    visibleIds = (await listArtifacts(ctx, actor, { entityId: input.entityId, projectId: input.projectId })).map((a) => a.id);
  }
  if (!visibleIds.length) return [];

  const nowIso = new Date(input.now ?? Date.now()).toISOString();
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 100);
  const status = input.status ?? 'pending';
  if (visibleIds.length <= 500) {
    return queryDispatchRows(ctx, actor, { artifactIds: visibleIds, status, nowIso, limit });
  }
  const merged: DispatchItem[] = [];
  for (let i = 0; i < visibleIds.length; i += 500) {
    merged.push(...(await queryDispatchRows(ctx, actor, { artifactIds: visibleIds.slice(i, i + 500), status, nowIso, limit })));
  }
  const fifo = status === 'pending' || status === 'queued';
  merged.sort((a, b) => (fifo ? a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id) : b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)));
  return merged.slice(0, limit);
}

async function claimCandidate(
  ctx: Ctx, actor: Actor,
  d: { id: string; artifactId: string; entityId: string; commentId: string | null },
  nowIso: string, leaseExpiresAt: string,
): Promise<boolean> {
  return ctx.db.transaction().execute(async (trx) => {
    const res = await trx.updateTable('feedback_dispatches')
      .set({
        status: 'claimed',
        claimed_by_user: actor.userId,
        claimed_by_token: actor.tokenId ?? null,
        lease_expires_at: leaseExpiresAt,
        updated_at: nowIso,
      })
      .where('id', '=', d.id)
      .where((eb) => eb.or([
        eb('status', '=', 'queued'),
        eb.and([eb('status', '=', 'claimed'), eb('lease_expires_at', '<=', nowIso)]),
      ]))
      .executeTakeFirst();
    if (Number(res.numUpdatedRows) !== 1) return false;
    await recordAudit(ctx, {
      actor,
      action: 'dispatch.claimed',
      targetType: 'artifact',
      targetId: d.artifactId,
      entityId: d.entityId,
      metadata: { dispatchId: d.id, commentId: d.commentId, leaseExpiresAt },
    }, trx);
    return true;
  });
}

async function hydrateClaim(ctx: Ctx, actor: Actor, id: string, nowIso: string): Promise<ClaimedDispatch> {
  const [dispatch] = await queryDispatchRows(ctx, actor, { id, status: 'all', nowIso, limit: 1 });
  if (!dispatch) throw new NotFound('dispatch');
  const all = await listThreads(ctx, actor, { artifactId: dispatch.artifactId, unresolvedOnly: !dispatch.commentId });
  const threads = dispatch.commentId ? all.filter((t) => t.root.id === dispatch.commentId) : all;
  return { dispatch, threads };
}

/**
 * Atomically claims a dispatch with a timed lease (`editor`+ on the artifact).
 * With `dispatchId`, claims that specific item (Conflict if already claimed/finished).
 * Without `dispatchId`, claims the oldest queued/expired-lease item matching optional scope filters.
 */
export async function claimDispatch(
  ctx: Ctx, actor: Actor,
  input: { dispatchId?: string; entityId?: string; projectId?: string; artifactId?: string; leaseSeconds?: number; now?: number } = {},
): Promise<ClaimedDispatch | null> {
  if (input.leaseSeconds !== undefined && (!Number.isInteger(input.leaseSeconds) || input.leaseSeconds < MIN_LEASE_SEC || input.leaseSeconds > MAX_LEASE_SEC)) {
    throw new InvalidInput(`leaseSeconds must be an integer between ${MIN_LEASE_SEC} and ${MAX_LEASE_SEC}`, 'leaseSeconds');
  }
  const nowMs = input.now ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const leaseExpiresAt = new Date(nowMs + (input.leaseSeconds ?? DEFAULT_LEASE_SEC) * 1000).toISOString();

  if (input.dispatchId) {
    const d = await ctx.db.selectFrom('feedback_dispatches').selectAll().where('id', '=', input.dispatchId).executeTakeFirst();
    if (!d) throw new NotFound('dispatch');
    await requireRole(ctx, actor, { type: 'artifact', id: d.artifact_id }, 'editor');
    const won = await claimCandidate(
      ctx, actor,
      { id: d.id, artifactId: d.artifact_id, entityId: d.entity_id, commentId: d.comment_id },
      nowIso, leaseExpiresAt,
    );
    if (!won) {
      const cur = await ctx.db.selectFrom('feedback_dispatches').select('status').where('id', '=', d.id).executeTakeFirst();
      throw new Conflict(cur?.status === 'claimed' ? 'dispatch is already claimed' : `dispatch is already ${cur?.status ?? 'finished'}`);
    }
    return hydrateClaim(ctx, actor, d.id, nowIso);
  }

  if (actor.tokenScope === 'read') throw new Forbidden('read-only token');
  if (input.artifactId) await requireRole(ctx, actor, { type: 'artifact', id: input.artifactId }, 'editor');

  const candidates = await claimableRows(ctx, actor, nowIso, 100, { entityId: input.entityId, projectId: input.projectId, artifactId: input.artifactId });
  for (const c of candidates) {
    const won = await claimCandidate(ctx, actor, c, nowIso, leaseExpiresAt);
    if (won) return hydrateClaim(ctx, actor, c.id, nowIso);
  }
  return null;
}

/** Marks a dispatch completed (`editor`+). Refuses completion if another agent holds an active lease (unless owner). */
export async function completeDispatch(
  ctx: Ctx, actor: Actor,
  input: { dispatchId: string; summary?: string | null; resolvedVersion?: number | null; now?: number },
): Promise<DispatchItem> {
  const d = await ctx.db.selectFrom('feedback_dispatches').selectAll().where('id', '=', input.dispatchId).executeTakeFirst();
  if (!d) throw new NotFound('dispatch');
  const role = await requireRole(ctx, actor, { type: 'artifact', id: d.artifact_id }, 'editor');
  const summary = trimOptionalText(input.summary, 'summary');

  let resolvedVersion: number | null = null;
  if (input.resolvedVersion !== undefined && input.resolvedVersion !== null) {
    if (!Number.isInteger(input.resolvedVersion) || input.resolvedVersion < 1) {
      throw new InvalidInput('resolvedVersion must be a positive integer', 'resolvedVersion');
    }
    const ver = await ctx.db.selectFrom('versions').select('number')
      .where('artifact_id', '=', d.artifact_id).where('number', '=', input.resolvedVersion).executeTakeFirst();
    if (!ver) throw new InvalidInput('version does not exist on this artifact', 'resolvedVersion');
    resolvedVersion = input.resolvedVersion;
  }

  const nowIso = new Date(input.now ?? Date.now()).toISOString();
  await ctx.db.transaction().execute(async (trx) => {
    await trx.updateTable('feedback_dispatches').set({ updated_at: d.updated_at }).where('id', '=', d.id).execute();
    const cur = await trx.selectFrom('feedback_dispatches').selectAll().where('id', '=', d.id).executeTakeFirst();
    if (!cur) throw new NotFound('dispatch');
    if (cur.status === 'done' || cur.status === 'canceled') throw new Conflict(`dispatch is already ${cur.status}`);
    if (cur.status === 'claimed' && cur.lease_expires_at && cur.lease_expires_at > nowIso && cur.claimed_by_user !== actor.userId && role !== 'owner') {
      throw new Conflict('dispatch is currently claimed by another agent');
    }
    await trx.updateTable('feedback_dispatches').set({
      status: 'done',
      lease_expires_at: null,
      summary,
      resolved_version: resolvedVersion,
      updated_at: nowIso,
      completed_at: nowIso,
    }).where('id', '=', d.id).execute();
    await recordAudit(ctx, {
      actor,
      action: 'dispatch.completed',
      targetType: 'artifact',
      targetId: cur.artifact_id,
      entityId: cur.entity_id,
      metadata: { dispatchId: cur.id, commentId: cur.comment_id, resolvedVersion },
    }, trx);
  });

  const [item] = await queryDispatchRows(ctx, actor, { id: d.id, status: 'all', nowIso, limit: 1 });
  if (!item) throw new NotFound('dispatch');
  return item;
}

/** Pending dispatches for one artifact, annotated with whether the current actor can cancel each item. */
export async function pendingDispatchesForArtifact(ctx: Ctx, actor: Actor, artifactId: string, now?: number): Promise<ArtifactPendingDispatch[]> {
  const role = await requireRole(ctx, actor, { type: 'artifact', id: artifactId }, 'viewer');
  const items = await listDispatches(ctx, actor, { artifactId, status: 'pending', limit: 100, now });
  return items.map((d) => ({
    id: d.id,
    status: (d.status === 'claimed' ? 'claimed' : 'queued'),
    commentId: d.commentId,
    note: d.note,
    createdBy: d.createdBy.name,
    createdAt: d.createdAt,
    leaseExpiresAt: d.leaseExpiresAt,
    canCancel: actor.tokenScope !== 'read' && ((d.createdBy.id === actor.userId && roleAtLeast(role, 'commenter')) || roleAtLeast(role, 'editor')),
  }));
}

/** Fast count of pending dispatches on an artifact already authorized by caller (getArtifact). */
export async function countPendingDispatches(ctx: Ctx, artifactId: string): Promise<number> {
  const row = await ctx.db.selectFrom('feedback_dispatches')
    .select((eb) => eb.fn.countAll().as('n'))
    .where('artifact_id', '=', artifactId)
    .where('status', 'in', ['queued', 'claimed'])
    .executeTakeFirstOrThrow();
  return Number(row.n);
}

/**
 * Queued dispatches (or lapsed leases) this actor may claim — editor+ on the artifact, inside the token's narrowing —
 * oldest first, at most `want`. Reads the queue first and authorizes each page in one batch, so the cost follows the
 * queue (≤ SCAN_PAGES pages), not how many artifacts the actor can see (every one, for an instance admin).
 */
const SCAN_PAGE = 200;
const SCAN_PAGES = 10;
async function claimableRows(
  ctx: Ctx, actor: Actor, nowIso: string, want: number,
  scope: { entityId?: string; projectId?: string; artifactId?: string } = {},
): Promise<{ id: string; artifactId: string; entityId: string; commentId: string | null; createdAt: string }[]> {
  const out: { id: string; artifactId: string; entityId: string; commentId: string | null; createdAt: string }[] = [];
  if (actor.tokenScope === 'read') return out;
  let after: { createdAt: string; id: string } | null = null;
  for (let page = 0; page < SCAN_PAGES && out.length < want; page++) {
    let q = ctx.db.selectFrom('feedback_dispatches as d').innerJoin('artifacts as a', 'a.id', 'd.artifact_id')
      .select(['d.id', 'd.artifact_id', 'd.entity_id', 'd.comment_id', 'd.created_at', 'a.project_id'])
      .where('a.deleted_at', 'is', null)
      .where((eb) => eb.or([eb('d.status', '=', 'queued'), eb.and([eb('d.status', '=', 'claimed'), eb('d.lease_expires_at', '<=', nowIso)])]));
    const entityId = scope.entityId ?? actor.tokenEntityId;
    if (entityId) q = q.where('a.entity_id', '=', entityId);
    if (scope.projectId) q = q.where('a.project_id', '=', scope.projectId);
    if (scope.artifactId) q = q.where('d.artifact_id', '=', scope.artifactId);
    if (after) {
      const { createdAt, id } = after;
      q = q.where((eb) => eb.or([eb('d.created_at', '>', createdAt), eb.and([eb('d.created_at', '=', createdAt), eb('d.id', '>', id)])]));
    }
    const rows = await q.orderBy('d.created_at').orderBy('d.id').limit(SCAN_PAGE).execute();
    const ok = await artifactsAtLeast(ctx, actor, rows.map((r) => ({ id: r.artifact_id, entity_id: r.entity_id, project_id: r.project_id })), 'editor');
    for (const r of rows) {
      if (ok.has(r.artifact_id) && out.length < want) out.push({ id: r.id, artifactId: r.artifact_id, entityId: r.entity_id, commentId: r.comment_id, createdAt: r.created_at });
    }
    if (rows.length < SCAN_PAGE) break;
    after = { createdAt: rows[rows.length - 1].created_at, id: rows[rows.length - 1].id };
  }
  return out;
}

/**
 * Queued feedback this actor could claim right now: queued items (or lapsed leases) on artifacts where it is editor+,
 * with a write token. Feeds the hint MCP adds to tool replies (src/mcp/server.ts), so agents notice feedback without
 * polling `list_dispatches`. Counts up to 100.
 */
export async function claimableFeedback(ctx: Ctx, actor: Actor, now = Date.now()): Promise<{ count: number; oldest: string | null; more: boolean }> {
  const mine = await claimableRows(ctx, actor, new Date(now).toISOString(), 101);
  return { count: Math.min(mine.length, 100), oldest: mine[0]?.createdAt ?? null, more: mine.length > 100 };
}
