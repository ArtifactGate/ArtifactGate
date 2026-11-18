import type { DB, GrantScope } from '@/db/types';
import type { Transaction } from 'kysely';
import { recordAudit } from '@/domain/audit';
import { SYSTEM, type Ctx } from '@/domain/ctx';
import { getDirectory } from '@/google/directory';
import { GOOGLE_ISSUER, reconcileTarget } from '@/jobs/group-sync';
import type { LoginClaims } from './oidc';

export type GoogleAccess = { grants: { grantId: string; member: boolean }[]; domainEntityIds: string[] };
const NONE: GoogleAccess = { grants: [], domainEntityIds: [] };

/**
 * Before admission, outside any transaction (network): which grants' groups contain this Google user (hasMember covers
 * nesting) and which entities link their Workspace domain. Only verified Google logins count; a linked domain also needs
 * the hd claim (consumer accounts have none). A failing group check is left out, so its cached state stays as it was.
 */
export async function checkGoogleAccess(ctx: Ctx, claims: LoginClaims): Promise<GoogleAccess> {
  const email = claims.email?.trim().toLowerCase();
  if (claims.iss !== GOOGLE_ISSUER || !claims.emailVerified || !email) return NONE;
  const grants: GoogleAccess['grants'] = [];
  const dir = getDirectory(ctx);
  if (dir) {
    const rows = await ctx.db.selectFrom('group_grants').select(['id', 'group_email']).execute();
    const byGroup = new Map<string, string[]>();
    for (const r of rows) byGroup.set(r.group_email, [...(byGroup.get(r.group_email) ?? []), r.id]);
    for (const [group, ids] of byGroup) {
      try {
        const member = await dir.hasMember(group, email);
        for (const grantId of ids) grants.push({ grantId, member });
      } catch (e) {
        ctx.log.warn({ group: JSON.stringify(group), err: (e as Error).message }, 'group check at login failed; keeping last-known state');
      }
    }
  }
  const hd = claims.hd?.trim().toLowerCase();
  const domainEntityIds = hd && email.endsWith(`@${hd}`)
    ? (await ctx.db.selectFrom('entity_domains').select('entity_id').where('domain', '=', hd).execute()).map((r) => r.entity_id)
    : [];
  return { grants, domainEntityIds };
}

export const admitsByGoogle = (a: GoogleAccess | undefined) => !!a && (a.grants.some((g) => g.member) || a.domainEntityIds.length > 0);

/** After a successful Google login: update the member cache for this email, join linked-domain entities, refresh the identity email, reconcile. */
export async function applyGoogleAccess(ctx: Ctx, userId: string, claims: LoginClaims, access: GoogleAccess): Promise<void> {
  const email = claims.email?.trim().toLowerCase();
  if (claims.iss !== GOOGLE_ISSUER || !claims.emailVerified || !email) return;
  await ctx.db.transaction().execute(async (trx) => {
    await trx.updateTable('identities').set({ email }).where('issuer', '=', GOOGLE_ISSUER).where('subject', '=', claims.sub).where('user_id', '=', userId).execute();
    for (const g of access.grants) {
      if (g.member) await trx.insertInto('group_grant_members').values({ grant_id: g.grantId, email }).onConflict((oc) => oc.columns(['grant_id', 'email']).doNothing()).execute();
      else await trx.deleteFrom('group_grant_members').where('grant_id', '=', g.grantId).where('email', '=', email).execute();
    }
    for (const entityId of access.domainEntityIds) {
      const r = await trx.insertInto('entity_members').values({ entity_id: entityId, user_id: userId, role: 'member', source: 'domain', created_at: new Date().toISOString() })
        .onConflict((oc) => oc.columns(['entity_id', 'user_id']).doNothing()).returning('user_id').executeTakeFirst();
      if (r) await recordAudit(ctx, { actor: SYSTEM, action: 'entity.domain_joined', targetType: 'user', targetId: userId, entityId, metadata: { domain: claims.hd } }, trx);
    }
    // Every target this email touches: the grants just checked plus any whose cache already lists it (e.g. a check failed).
    const targets = await trx.selectFrom('group_grants as g').select(['g.scope', 'g.target_id'])
      .where((eb) => eb.or([
        eb('g.id', 'in', access.grants.length ? access.grants.map((x) => x.grantId) : ['']),
        eb('g.id', 'in', eb.selectFrom('group_grant_members').select('grant_id').where('email', '=', email)),
      ])).distinct().execute();
    await reconcileAll(ctx, trx, targets);
  });
}

async function reconcileAll(ctx: Ctx, trx: Transaction<DB>, targets: { scope: GrantScope; target_id: string }[]) {
  for (const t of targets) await reconcileTarget(ctx, trx, { scope: t.scope, targetId: t.target_id });
}
