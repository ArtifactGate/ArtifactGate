import crypto from 'node:crypto';
import type { Transaction } from 'kysely';
import type { DB } from '@/db/types';
import type { LoginClaims } from '@/auth/oidc';
import { recordAudit } from '@/domain/audit';
import { SYSTEM, type Ctx } from '@/domain/ctx';
import { acceptInvitesForEmail } from '@/domain/invites';
import { ensureUser } from '@/domain/users';

export type Refusal = 'link_required' | 'inactive' | 'denied';
export type Admission = { userId: string } | { refused: Refusal };

class Refuse extends Error { constructor(readonly reason: Refusal) { super(reason); } }
/** A concurrent login won a unique-constraint race; roll back and decide again on the committed state. */
class Retry extends Error {}

/**
 * Decides who a login becomes. Rules, first match wins:
 * 1 known (iss, sub) → its user · 2 link attempt → bind to linker · 3 unverified/no email → denied ·
 * 4 user with that email exists → link_required (never auto-link) · 5 pending invites → create + bind + accept ·
 * 6 BOOTSTRAP_ADMIN_EMAIL with no instance admin yet → create admin + bind · 7 denied.
 * All writes happen in one transaction; refusals roll back everything.
 */
export async function admitLogin(ctx: Ctx, input: { idpId: string; claims: LoginClaims; linkUserId?: string }): Promise<Admission> {
  const email = input.claims.email?.trim().toLowerCase();
  const meta = { idpId: input.idpId, issuer: input.claims.iss, email: email ?? null };
  for (let attempt = 0; ; attempt++) {
    try {
      const { userId, rule } = await ctx.db.transaction().execute(async (trx) => {
        const r = await decide(ctx, trx, input, email);
        await recordAudit(ctx, { actor: SYSTEM, action: 'login.succeeded', targetType: 'user', targetId: r.userId, metadata: { ...meta, rule: r.rule } }, trx);
        return r;
      });
      ctx.log.info({ userId, rule, issuer: JSON.stringify(meta.issuer), email: JSON.stringify(meta.email) }, 'login admitted');
      return { userId };
    } catch (e) {
      // After one retry the racing write is committed, so rule 1 or 4 decides; a second Retry is a bug.
      if (e instanceof Retry && attempt === 0) continue;
      if (!(e instanceof Refuse)) throw e;
      await recordAudit(ctx, { actor: SYSTEM, action: 'login.refused', metadata: { ...meta, reason: e.reason } });
      ctx.log.warn({ reason: e.reason, issuer: JSON.stringify(meta.issuer), email: JSON.stringify(meta.email) }, 'login refused');
      return { refused: e.reason };
    }
  }
}

async function decide(
  ctx: Ctx, trx: Transaction<DB>, { idpId, claims, linkUserId }: { idpId: string; claims: LoginClaims; linkUserId?: string }, email: string | undefined,
): Promise<{ userId: string; rule: number }> {
  // 1. Known identity. Issuer compared exactly as the provider sent it (may end with "/").
  const known = await trx.selectFrom('identities').innerJoin('users', 'users.id', 'identities.user_id')
    .select(['users.id', 'users.status']).where('identities.issuer', '=', claims.iss).where('identities.subject', '=', claims.sub).executeTakeFirst();
  if (known) {
    if (linkUserId && linkUserId !== known.id) throw new Refuse('denied');
    if (known.status !== 'active') throw new Refuse('inactive');
    return { userId: known.id, rule: 1 };
  }

  const bindTo = async (userId: string) => {
    const r = await trx.insertInto('identities').values({
      id: crypto.randomUUID(), user_id: userId, provider_id: idpId, issuer: claims.iss, subject: claims.sub,
      email: email ?? '', created_at: new Date().toISOString(),
    }).onConflict((oc) => oc.columns(['issuer', 'subject']).doNothing()).returning('id').executeTakeFirst();
    if (!r) throw new Retry();
  };

  // 2. Explicit link by an already logged-in user (the route checks the session belongs to linkUserId).
  if (linkUserId) {
    const u = await trx.selectFrom('users').select('status').where('id', '=', linkUserId).executeTakeFirst();
    if (!u) throw new Refuse('denied');
    if (u.status !== 'active') throw new Refuse('inactive');
    await bindTo(linkUserId);
    await recordAudit(ctx, { actor: SYSTEM, action: 'identity.linked', targetType: 'user', targetId: linkUserId, metadata: { idpId, issuer: claims.iss, email: email ?? null } }, trx);
    return { userId: linkUserId, rule: 2 };
  }

  // 3–4. Email admission needs a verified email that no account owns yet.
  if (!claims.emailVerified || !email) throw new Refuse('denied');
  if (await trx.selectFrom('users').select('id').where('email', '=', email).executeTakeFirst()) throw new Refuse('link_required');

  const create = async (instanceAdmin: boolean) => {
    const u = await ensureUser(ctx, SYSTEM, { email, name: claims.name, instanceAdmin }, trx);
    if (!u.created) throw new Retry(); // created concurrently → rule 4 on retry
    await bindTo(u.id);
    return u.id;
  };

  // 5. Pending invites: user, identity and every acceptance commit together or not at all.
  const invited = await trx.selectFrom('invites').select('id')
    .where('email', '=', email).where('accepted_at', 'is', null).where('expires_at', '>', new Date().toISOString()).executeTakeFirst();
  if (invited) {
    const userId = await create(false);
    if ((await acceptInvitesForEmail(ctx, trx, userId, email)) === 0) throw new Refuse('denied');
    return { userId, rule: 5 };
  }

  // 6. Bootstrap admin. Race-safe without locks: users.email is unique and only this one email qualifies,
  // so concurrent first logins can create at most one user here. Losers either lose the insert (retry → rule 4)
  // or, under READ COMMITTED, see the winner's admin here and fall through to denied. Never two admins.
  if (email === ctx.config.bootstrapAdminEmail
    && !(await trx.selectFrom('users').select('id').where('is_instance_admin', '=', 1).executeTakeFirst())) {
    return { userId: await create(true), rule: 6 };
  }

  throw new Refuse('denied');
}
