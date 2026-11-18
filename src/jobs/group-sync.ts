import type { Transaction } from 'kysely';
import type { DB, GrantScope } from '@/db/types';
import { recordAudit } from '@/domain/audit';
import { SYSTEM, type Ctx } from '@/domain/ctx';
import { downgradeOwnerShares } from '@/domain/entities';
import { expandGroup, getDirectory } from '@/google/directory';

export const GOOGLE_ISSUER = 'https://accounts.google.com';
const RANK: Record<string, number> = { member: 1, admin: 2, viewer: 1, commenter: 2, editor: 3 };
const isGroupSource = (s: string) => s.startsWith('group:');

/**
 * Makes the target's group-sourced memberships match its grants and their cached members. Only rows whose source
 * starts with "group:" are written; direct / invite / domain rows win and are never touched. Several grants → highest role.
 * Only users who sign in with Google (identity issuer = Google, matched on that identity's email) are materialized.
 */
export async function reconcileTarget(ctx: Ctx, trx: Transaction<DB>, target: { scope: GrantScope; targetId: string }): Promise<{ added: number; removed: number; changed: number }> {
  const rows = await trx.selectFrom('group_grants as gg')
    .innerJoin('group_grant_members as m', 'm.grant_id', 'gg.id')
    .innerJoin('identities as i', (j) => j.on('i.issuer', '=', GOOGLE_ISSUER).on((eb) => eb(eb.fn('lower', ['i.email']), '=', eb.ref('m.email'))))
    .innerJoin('users as u', 'u.id', 'i.user_id')
    .select(['gg.id as grantId', 'gg.role', 'gg.entity_id as entityId', 'u.id as userId'])
    .where('gg.scope', '=', target.scope).where('gg.target_id', '=', target.targetId).where('u.status', '=', 'active')
    .execute();

  const desired = new Map<string, { role: string; grantId: string }>();
  for (const r of rows) {
    const cur = desired.get(r.userId);
    if (!cur || RANK[r.role] > RANK[cur.role] || (RANK[r.role] === RANK[cur.role] && r.grantId < cur.grantId)) desired.set(r.userId, { role: r.role, grantId: r.grantId });
  }

  let entityId: string | undefined = target.scope === 'entity' ? target.targetId : rows[0]?.entityId;
  if (target.scope !== 'entity' && desired.size) {
    // Same rule as invites/sharing: non-members only when the entity allows external sharing.
    const e = await trx.selectFrom('entities').select(['id', 'allow_external_sharing']).where('id', '=', entityId!).executeTakeFirst();
    if (e && Number(e.allow_external_sharing) === 0) {
      const members = new Set((await trx.selectFrom('entity_members').select('user_id').where('entity_id', '=', e.id).execute()).map((m) => m.user_id));
      for (const uid of [...desired.keys()]) if (!members.has(uid)) desired.delete(uid);
    }
  }

  const now = new Date().toISOString();
  let added = 0, removed = 0, changed = 0;
  if (target.scope === 'entity') {
    const existing = await trx.selectFrom('entity_members').select(['user_id', 'role', 'source']).where('entity_id', '=', target.targetId).execute();
    const byUser = new Map(existing.map((r) => [r.user_id, r]));
    for (const [userId, d] of desired) {
      const cur = byUser.get(userId);
      const role = d.role as 'admin' | 'member';
      if (!cur) {
        await trx.insertInto('entity_members').values({ entity_id: target.targetId, user_id: userId, role, source: `group:${d.grantId}`, created_at: now }).execute();
        added++;
      } else if (isGroupSource(cur.source) && (cur.role !== role || cur.source !== `group:${d.grantId}`)) {
        await trx.updateTable('entity_members').set({ role, source: `group:${d.grantId}` }).where('entity_id', '=', target.targetId).where('user_id', '=', userId).execute();
        changed++;
      }
    }
    const admins = existing.filter((r) => r.role === 'admin').length;
    for (const r of existing) {
      if (!isGroupSource(r.source) || desired.has(r.user_id)) continue;
      if (r.role === 'admin' && admins - removed <= 1) {
        ctx.log.warn({ entityId: target.targetId, userId: r.user_id }, 'group sync kept the last entity admin');
        continue;
      }
      await trx.deleteFrom('entity_members').where('entity_id', '=', target.targetId).where('user_id', '=', r.user_id).execute();
      await downgradeOwnerShares(ctx, trx, SYSTEM, target.targetId, r.user_id);
      removed++;
    }
  } else {
    const t = trx.selectFrom('share_members').select(['user_id', 'role', 'source']).where('target_type', '=', target.scope).where('target_id', '=', target.targetId);
    const existing = await t.execute();
    const byUser = new Map(existing.map((r) => [r.user_id, r]));
    for (const [userId, d] of desired) {
      const cur = byUser.get(userId);
      const role = d.role as 'viewer' | 'commenter' | 'editor';
      if (!cur) {
        await trx.insertInto('share_members').values({ target_type: target.scope, target_id: target.targetId, user_id: userId, role, source: `group:${d.grantId}`, created_at: now }).execute();
        added++;
      } else if (isGroupSource(cur.source) && (cur.role !== role || cur.source !== `group:${d.grantId}`)) {
        await trx.updateTable('share_members').set({ role, source: `group:${d.grantId}` })
          .where('target_type', '=', target.scope).where('target_id', '=', target.targetId).where('user_id', '=', userId).execute();
        changed++;
      }
    }
    for (const r of existing) {
      if (!isGroupSource(r.source) || desired.has(r.user_id)) continue;
      await trx.deleteFrom('share_members').where('target_type', '=', target.scope).where('target_id', '=', target.targetId).where('user_id', '=', r.user_id).execute();
      removed++;
    }
  }

  if (added || removed || changed) {
    // The grant may be gone already (deleted grant → removals only): find the entity from the target itself.
    entityId ??= target.scope === 'project'
      ? (await trx.selectFrom('projects').select('entity_id').where('id', '=', target.targetId).executeTakeFirst())?.entity_id
      : (await trx.selectFrom('artifacts').select('entity_id').where('id', '=', target.targetId).executeTakeFirst())?.entity_id;
    await recordAudit(ctx, { actor: SYSTEM, action: 'group_sync.applied', targetType: target.scope, targetId: target.targetId, entityId, metadata: { added, removed, changed } }, trx);
  }
  return { added, removed, changed };
}

/** Resolves one grant from Google and applies it. On any error nothing changes except the grant's failure fields. */
export async function syncGrant(ctx: Ctx, grantId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const g = await ctx.db.selectFrom('group_grants').selectAll().where('id', '=', grantId).executeTakeFirst();
  if (!g) return { ok: false, error: 'grant not found' };
  const dir = getDirectory(ctx);
  if (!dir) return { ok: false, error: 'Google group sync is not configured' };
  let emails: Set<string>;
  try {
    emails = await expandGroup(dir, g.group_email); // outside any transaction: network
  } catch (e) {
    const error = String((e as Error).message ?? e).slice(0, 500);
    await ctx.db.updateTable('group_grants').set((eb) => ({ failures: eb('failures', '+', 1), last_error: error })).where('id', '=', grantId).execute();
    await recordAudit(ctx, { actor: SYSTEM, action: 'group_sync.failed', targetType: g.scope, targetId: g.target_id, entityId: g.entity_id, metadata: { grantId, group: g.group_email, error } });
    ctx.log.error({ grantId, group: JSON.stringify(g.group_email), error }, 'group sync failed; keeping last-known members');
    return { ok: false, error };
  }
  await ctx.db.transaction().execute(async (trx) => {
    await trx.deleteFrom('group_grant_members').where('grant_id', '=', grantId).execute();
    const list = [...emails];
    for (let i = 0; i < list.length; i += 400) {
      await trx.insertInto('group_grant_members').values(list.slice(i, i + 400).map((email) => ({ grant_id: grantId, email }))).execute();
    }
    await trx.updateTable('group_grants').set({ last_synced_at: new Date().toISOString(), last_error: null, failures: 0 }).where('id', '=', grantId).execute();
    await reconcileTarget(ctx, trx, { scope: g.scope, targetId: g.target_id });
  });
  return { ok: true };
}

/** Every grant, one at a time; a failing grant never stops the others. */
export async function runGroupSync(ctx: Ctx): Promise<{ grants: number; failed: number }> {
  const ids = (await ctx.db.selectFrom('group_grants').select('id').orderBy('created_at').execute()).map((r) => r.id);
  let failed = 0;
  for (const id of ids) if (!(await syncGrant(ctx, id)).ok) failed++;
  return { grants: ids.length, failed };
}
