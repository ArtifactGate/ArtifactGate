import { recordAudit } from '@/domain/audit';
import { SYSTEM, type Ctx } from '@/domain/ctx';
import { getDirectory } from '@/google/directory';
import { GOOGLE_ISSUER, reconcileTarget } from '@/jobs/group-sync';
import type { LoginClaims } from './oidc';

/**
 * grants: fresh answers from Google. cachedGrantIds: grants Google didn't answer for in time whose last sync already
 * lists this account (admission may use them; their cache is left as it was). domainEntityIds: linked-domain entities.
 */
export type GoogleAccess = { grants: { grantId: string; member: boolean }[]; cachedGrantIds: string[]; domainEntityIds: string[] };
const NONE: GoogleAccess = { grants: [], cachedGrantIds: [], domainEntityIds: [] };
const DEADLINE_MS = 5000;

const isGoogle = (c: LoginClaims) => c.iss === GOOGLE_ISSUER && c.emailVerified && !!c.email?.trim();

/**
 * Before admission, outside any transaction (network). Asks Google (hasMember by account id, nesting included) for every
 * granted group in parallel, one attempt each, all within `deadlineMs`: a slow Google never holds a sign-in for long.
 * A linked domain needs the hd claim (consumer accounts have none) and an email at that domain.
 */
export async function checkGoogleAccess(ctx: Ctx, claims: LoginClaims, opts: { deadlineMs?: number } = {}): Promise<GoogleAccess> {
  if (!isGoogle(claims)) return NONE;
  const email = claims.email!.trim().toLowerCase();
  const grants: GoogleAccess['grants'] = [];
  const answered = new Set<string>();
  const rows = await ctx.db.selectFrom('group_grants').select(['id', 'group_email']).execute();
  const dir = getDirectory(ctx);
  if (dir && rows.length) {
    const byGroup = new Map<string, string[]>();
    for (const r of rows) byGroup.set(r.group_email, [...(byGroup.get(r.group_email) ?? []), r.id]);
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<void>((r) => { timer = setTimeout(r, opts.deadlineMs ?? DEADLINE_MS); });
    const checks = [...byGroup].map(async ([group, ids]) => {
      try {
        const member = await dir.hasMember(group, claims.sub, { quick: true });
        for (const grantId of ids) { grants.push({ grantId, member }); answered.add(grantId); }
      } catch (e) {
        ctx.log.warn({ group: JSON.stringify(group), err: (e as Error).message }, 'group check at sign-in failed; using the last sync');
      }
    });
    await Promise.race([Promise.all(checks), deadline]);
    clearTimeout(timer);
  }
  const unanswered = rows.map((r) => r.id).filter((id) => !answered.has(id));
  const cachedGrantIds = unanswered.length
    ? (await ctx.db.selectFrom('group_grant_members').select('grant_id')
      .where('subject', '=', claims.sub).where('member', '=', 1).where('grant_id', 'in', unanswered).execute()).map((r) => r.grant_id)
    : [];
  const hd = claims.hd?.trim().toLowerCase();
  const domainEntityIds = hd && email.endsWith(`@${hd}`)
    ? (await ctx.db.selectFrom('entity_domains').select('entity_id').where('domain', '=', hd).execute()).map((r) => r.entity_id)
    : [];
  return { grants: [...grants], cachedGrantIds, domainEntityIds };
}

export const admitsByGoogle = (a: GoogleAccess | undefined) =>
  !!a && (a.grants.some((g) => g.member) || a.cachedGrantIds.length > 0 || a.domainEntityIds.length > 0);

/** After a successful Google login: record Google's answers for this account, join linked-domain entities, refresh the identity email, reconcile. */
export async function applyGoogleAccess(ctx: Ctx, userId: string, claims: LoginClaims, access: GoogleAccess): Promise<void> {
  if (!isGoogle(claims)) return;
  const email = claims.email!.trim().toLowerCase();
  await ctx.db.transaction().execute(async (trx) => {
    const now = new Date().toISOString();
    await trx.updateTable('identities').set({ email }).where('issuer', '=', GOOGLE_ISSUER).where('subject', '=', claims.sub).where('user_id', '=', userId).execute();
    for (const g of access.grants) {
      // A fresh answer, member or not; checked_at = now so an in-flight sync with an older snapshot keeps it.
      await trx.insertInto('group_grant_members').values({ grant_id: g.grantId, subject: claims.sub, email, member: g.member ? 1 : 0, checked_at: now })
        .onConflict((oc) => oc.columns(['grant_id', 'subject']).doUpdateSet({ email, member: g.member ? 1 : 0, checked_at: now })).execute();
    }
    for (const entityId of access.domainEntityIds) {
      const r = await trx.insertInto('entity_members').values({ entity_id: entityId, user_id: userId, role: 'member', source: 'domain', created_at: now })
        .onConflict((oc) => oc.columns(['entity_id', 'user_id']).doNothing()).returning('user_id').executeTakeFirst();
      if (r) await recordAudit(ctx, { actor: SYSTEM, action: 'entity.domain_joined', targetType: 'user', targetId: userId, entityId, metadata: { domain: claims.hd } }, trx);
    }
    // Every target this account touches: grants just answered plus any whose cache lists it.
    const targets = await trx.selectFrom('group_grants as g').select(['g.scope', 'g.target_id'])
      .where((eb) => eb.or([
        eb('g.id', 'in', access.grants.length ? access.grants.map((x) => x.grantId) : ['']),
        eb('g.id', 'in', eb.selectFrom('group_grant_members').select('grant_id').where('subject', '=', claims.sub)),
      ])).distinct().execute();
    for (const t of targets) await reconcileTarget(ctx, trx, { scope: t.scope, targetId: t.target_id });
  });
}
