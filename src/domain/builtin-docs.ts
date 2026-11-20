import type { Transaction } from 'kysely';
import type { DB } from '@/db/types';
import { recordAudit } from './audit';
import { SYSTEM, type Ctx } from './ctx';
import { getSetting } from './instance-settings';

/** instance_settings keys for the built-in guides (written by src/jobs/builtin-docs.ts). */
export const DOCS_KEYS = {
  systemUser: 'docs.system_user', entity: 'docs.entity', entityPending: 'docs.entity_pending', seeded: 'docs.seeded',
  userProject: 'docs.user_project', userGuide: 'docs.user_guide', adminProject: 'docs.admin_project', adminGuide: 'docs.admin_guide',
} as const;

/** Viewer access to the "How to use" project for a new user, while its User guide still exists. Called by ensureUser. */
export async function shareUserGuide(ctx: Ctx, trx: Transaction<DB>, userId: string): Promise<void> {
  if (!(await getSetting(trx, DOCS_KEYS.seeded))) return;
  const projectId = await getSetting(trx, DOCS_KEYS.userProject);
  const guideId = await getSetting(trx, DOCS_KEYS.userGuide);
  if (!projectId || !guideId) return;
  const live = await trx.selectFrom('artifacts').select('id').where('id', '=', guideId).where('deleted_at', 'is', null).executeTakeFirst();
  if (!live) return;
  const r = await trx.insertInto('share_members')
    .values({ target_type: 'project', target_id: projectId, user_id: userId, role: 'viewer', source: 'builtin', created_at: new Date().toISOString() })
    .onConflict((oc) => oc.columns(['target_type', 'target_id', 'user_id']).doNothing()).executeTakeFirst();
  if (Number(r.numInsertedOrUpdatedRows ?? 0) > 0) await auditGuideShare(ctx, trx, projectId, [userId]);
}

/** Built-in shares are access grants like any other: one `share.builtin` event per batch, with who got it. */
export async function auditGuideShare(ctx: Ctx, trx: Transaction<DB>, projectId: string, userIds: string[]): Promise<void> {
  if (!userIds.length) return;
  const p = await trx.selectFrom('projects').select('entity_id').where('id', '=', projectId).executeTakeFirst();
  await recordAudit(ctx, {
    actor: SYSTEM, action: 'share.builtin', targetType: 'project', targetId: projectId, entityId: p?.entity_id,
    metadata: { role: 'viewer', users: userIds.length, ...(userIds.length === 1 && { userId: userIds[0] }) },
  }, trx);
}
