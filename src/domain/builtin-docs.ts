import type { Transaction } from 'kysely';
import type { DB } from '@/db/types';
import { getSetting } from './instance-settings';

/** instance_settings keys for the built-in guides (written by src/jobs/builtin-docs.ts). */
export const DOCS_KEYS = {
  systemUser: 'docs.system_user', entity: 'docs.entity', seeded: 'docs.seeded',
  userProject: 'docs.user_project', userGuide: 'docs.user_guide', adminProject: 'docs.admin_project', adminGuide: 'docs.admin_guide',
} as const;

/** Viewer access to the "How to use" project for a new user, while its User guide still exists. Called by ensureUser. */
export async function shareUserGuide(trx: Transaction<DB>, userId: string): Promise<void> {
  if (!(await getSetting(trx, DOCS_KEYS.seeded))) return;
  const projectId = await getSetting(trx, DOCS_KEYS.userProject);
  const guideId = await getSetting(trx, DOCS_KEYS.userGuide);
  if (!projectId || !guideId) return;
  const live = await trx.selectFrom('artifacts').select('id').where('id', '=', guideId).where('deleted_at', 'is', null).executeTakeFirst();
  if (!live) return;
  await trx.insertInto('share_members')
    .values({ target_type: 'project', target_id: projectId, user_id: userId, role: 'viewer', source: 'builtin', created_at: new Date().toISOString() })
    .onConflict((oc) => oc.columns(['target_type', 'target_id', 'user_id']).doNothing()).execute();
}
