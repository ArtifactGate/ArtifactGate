import { lockRow } from '@/db/lock';
import { recordAudit } from './audit';
import type { Actor, Ctx } from './ctx';
import { downgradeOwnerShares, requireEntityAdmin } from './entities';
import { InvalidInput, NotFound } from './errors';
import { requireInstanceAdmin } from './users';
import { GOOGLE_ISSUER } from '@/jobs/group-sync';

const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
// Consumer Google mail: no Workspace hd claim, so these could never match anyway; refuse to make that explicit.
const CONSUMER = new Set(['gmail.com', 'googlemail.com']);

const normalize = (raw: string) => {
  const d = raw.trim().toLowerCase().replace(/^@/, '');
  if (!DOMAIN.test(d)) throw new InvalidInput('Enter a domain like yourco.com', 'domain');
  if (CONSUMER.has(d)) throw new InvalidInput('Consumer Gmail can’t be linked; link your Workspace domain', 'domain');
  return d;
};

/**
 * Instance admins only: a linked domain admits every verified Google Workspace user of that domain (hd claim) as a
 * member, so an entity admin must not be able to claim someone else's domain.
 */
export async function linkDomain(ctx: Ctx, actor: Actor, entityId: string, raw: string): Promise<void> {
  await requireInstanceAdmin(ctx, actor);
  const domain = normalize(raw);
  if (!(await ctx.db.selectFrom('entities').select('id').where('id', '=', entityId).executeTakeFirst())) throw new NotFound('entity');
  await ctx.db.transaction().execute(async (trx) => {
    const r = await trx.insertInto('entity_domains').values({ entity_id: entityId, domain, created_by: actor.userId, created_at: new Date().toISOString() })
      .onConflict((oc) => oc.columns(['entity_id', 'domain']).doNothing()).returning('domain').executeTakeFirst();
    if (r) await recordAudit(ctx, { actor, action: 'entity.domain_linked', targetType: 'entity', targetId: entityId, entityId, metadata: { domain } }, trx);
  });
}

/** Removes the link and the memberships it created (source 'domain'); direct members stay. */
export async function unlinkDomain(ctx: Ctx, actor: Actor, entityId: string, raw: string): Promise<void> {
  await requireInstanceAdmin(ctx, actor);
  const domain = raw.trim().toLowerCase().replace(/^@/, '');
  await ctx.db.transaction().execute(async (trx) => {
    await lockRow(trx, 'entities', entityId); // removes members: same lock as every other membership removal
    const r = await trx.deleteFrom('entity_domains').where('entity_id', '=', entityId).where('domain', '=', domain).executeTakeFirst();
    if (!Number(r.numDeletedRows)) throw new NotFound('linked domain');
    // Domain members were admitted by their Google account's domain, which may differ from users.email: drop every
    // domain-sourced member no remaining linked domain still covers, by either address.
    const left = (await trx.selectFrom('entity_domains').select('domain').where('entity_id', '=', entityId).execute()).map((r) => r.domain);
    const rows = await trx.selectFrom('entity_members').innerJoin('users', 'users.id', 'entity_members.user_id')
      .leftJoin('identities', (j) => j.onRef('identities.user_id', '=', 'users.id').on('identities.issuer', '=', GOOGLE_ISSUER))
      .select(['users.id', 'users.email', 'identities.email as gmail']).where('entity_members.entity_id', '=', entityId).where('entity_members.source', '=', 'domain').execute();
    const covered = (e: string | null) => !!e && left.some((d) => e.toLowerCase().endsWith(`@${d}`));
    const keep = new Set(rows.filter((r) => covered(r.email) || covered(r.gmail)).map((r) => r.id));
    const members = [...new Set(rows.map((r) => r.id))].filter((id) => !keep.has(id)).map((id) => ({ id }));
    for (const m of members) {
      await trx.deleteFrom('entity_members').where('entity_id', '=', entityId).where('user_id', '=', m.id).execute();
      await downgradeOwnerShares(ctx, trx, actor, entityId, m.id);
    }
    await recordAudit(ctx, { actor, action: 'entity.domain_unlinked', targetType: 'entity', targetId: entityId, entityId, metadata: { domain, removedMembers: members.length } }, trx);
  });
}

export async function listDomains(ctx: Ctx, actor: Actor, entityId: string): Promise<string[]> {
  await requireEntityAdmin(ctx, actor, entityId);
  return (await ctx.db.selectFrom('entity_domains').select('domain').where('entity_id', '=', entityId).orderBy('domain').execute()).map((r) => r.domain);
}
