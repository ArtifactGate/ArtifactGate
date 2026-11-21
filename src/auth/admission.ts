import crypto from 'node:crypto';
import type { Transaction } from 'kysely';
import type { DB } from '@/db/types';
import type { LoginClaims } from '@/auth/oidc';
import { recordAudit } from '@/domain/audit';
import { SYSTEM, type Ctx } from '@/domain/ctx';
import { acceptInvitesForEmail } from '@/domain/invites';
import { ensureUser } from '@/domain/users';
import { admitsByGoogle, type GoogleAccess } from './google-access';
import { DOCS_KEYS } from '@/domain/builtin-docs';
import { getSetting } from '@/domain/instance-settings';

export type Refusal = 'link_required' | 'inactive' | 'denied';
export type Admission = { userId: string } | { refused: Refusal };

const MAX_RETRIES = 3;

class Refuse extends Error {
  constructor(
    readonly reason: Refusal,
    readonly sawKnown = false,
    readonly sawExistingUser = false,
  ) {
    super(reason);
  }
}
/** A concurrent login won a race under READ COMMITTED; roll back and decide again on the committed state. */
class Retry extends Error {}

/**
 * Decides who a login becomes. Rules, first match wins:
 * 1 known (iss, sub) → its user · 2 link attempt → bind to linker · 3 unverified/no email → denied ·
 * 4 user with that email exists → bind if pre-provisioned (no identity yet, and instance admin / entity member /
 * pending invite; also accepts invites), else link_required (never auto-link an account that already has a login) · 5 pending invites → create + bind + accept ·
 * 5b Google login whose groups (hasMember) or Workspace domain (hd) are granted → create + bind (memberships applied by
 * applyGoogleAccess after commit) · 6 BOOTSTRAP_ADMIN_EMAIL with no instance admin yet → create admin + bind · 7 denied.
 * All writes happen in one transaction; refusals roll back everything.
 */
export async function admitLogin(ctx: Ctx, input: { idpId: string; claims: LoginClaims; linkUserId?: string; google?: GoogleAccess }): Promise<Admission> {
  const email = input.claims.email?.trim().toLowerCase();
  const meta = { idpId: input.idpId, issuer: input.claims.iss, email: email ?? null };
  for (let attempt = 0; ; attempt++) {
    try {
      const { userId, rule } = await ctx.db.transaction().execute(async (trx) => {
        const r = await decide(ctx, trx, input, email);
        // The IdP vouches for this address: the account's own email is now proven.
        if (input.claims.emailVerified && email) {
          await trx.updateTable('users').set({ email_verified_at: new Date().toISOString() })
            .where('id', '=', r.userId).where('email', '=', email).where('email_verified_at', 'is', null).execute();
        }
        await recordAudit(ctx, { actor: SYSTEM, action: 'login.succeeded', targetType: 'user', targetId: r.userId, metadata: { ...meta, rule: r.rule } }, trx);
        return r;
      });
      ctx.log.info({ userId, rule, issuer: JSON.stringify(meta.issuer), email: JSON.stringify(meta.email) }, 'login admitted');
      return { userId };
    } catch (e) {
      // Under Postgres READ COMMITTED, concurrent commits between statements can trigger up to two state transitions
      // (user created, then identity bound); cap retries at MAX_RETRIES so bugs still surface.
      if (e instanceof Retry && attempt < MAX_RETRIES) continue;
      if (!(e instanceof Refuse)) throw e;
      if (attempt < MAX_RETRIES && (await racedUnderReadCommitted(ctx, input.claims, email, e))) continue;
      await recordAudit(ctx, { actor: SYSTEM, action: 'login.refused', metadata: { ...meta, reason: e.reason } });
      ctx.log.warn({ reason: e.reason, issuer: JSON.stringify(meta.issuer), email: JSON.stringify(meta.email) }, 'login refused');
      return { refused: e.reason };
    }
  }
}

async function decide(
  ctx: Ctx, trx: Transaction<DB>, { idpId, claims, linkUserId, google }: { idpId: string; claims: LoginClaims; linkUserId?: string; google?: GoogleAccess }, email: string | undefined,
): Promise<{ userId: string; rule: number | string }> {
  // 1. Known identity. Issuer compared exactly as the provider sent it (may end with "/").
  const known = await trx.selectFrom('identities').innerJoin('users', 'users.id', 'identities.user_id')
    .select(['users.id', 'users.status', 'users.kind']).where('identities.issuer', '=', claims.iss).where('identities.subject', '=', claims.sub).executeTakeFirst();
  if (known) {
    if (known.kind === 'service') throw new Refuse('denied', true, true); // service accounts never sign in, even if an identity got attached
    if (linkUserId && linkUserId !== known.id) throw new Refuse('denied', true, true);
    if (known.status !== 'active') throw new Refuse('inactive', true, true);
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
    const u = await trx.selectFrom('users').select(['status', 'kind']).where('id', '=', linkUserId).executeTakeFirst();
    if (!u || u.kind === 'service') throw new Refuse('denied', false, true);
    if (u.status !== 'active') throw new Refuse('inactive', false, true);
    await bindTo(linkUserId);
    await recordAudit(ctx, { actor: SYSTEM, action: 'identity.linked', targetType: 'user', targetId: linkUserId, metadata: { idpId, issuer: claims.iss, email: email ?? null } }, trx);
    return { userId: linkUserId, rule: 2 };
  }

  // 3–4. Email admission needs a verified email that no account owns yet.
  if (!claims.emailVerified || !email) throw new Refuse('denied', false, true);
  const unlocked = await trx.selectFrom('users').select(['id', 'name']).where('email', '=', email).executeTakeFirst();
  if (unlocked) {
    // Touching a non-key column takes FOR NO KEY UPDATE on Postgres (compatible with FK KEY SHARE, serializes Rule 4 writers).
    await trx.updateTable('users').set({ name: unlocked.name }).where('id', '=', unlocked.id).execute();
    if (await trx.selectFrom('identities').select('id').where('issuer', '=', claims.iss).where('subject', '=', claims.sub).executeTakeFirst()) {
      throw new Retry();
    }
    const existing = await trx.selectFrom('users').select(['id', 'status', 'is_instance_admin', 'email_verified_at']).where('id', '=', unlocked.id).executeTakeFirstOrThrow();
    if (!(await isPreProvisioned(trx, existing, email))) throw new Refuse('link_required', false, true);
    if (existing.status !== 'active') throw new Refuse('inactive', false, true);
    await bindTo(existing.id);
    // A sign-in joined an existing account: as visible in the audit log as an explicit link.
    await recordAudit(ctx, { actor: SYSTEM, action: 'identity.linked', targetType: 'user', targetId: existing.id, metadata: { idpId, issuer: claims.iss, email, via: 'first_sign_in' } }, trx);
    await acceptInvitesForEmail(ctx, trx, existing.id, email);
    return { userId: existing.id, rule: 4 };
  }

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
    if ((await acceptInvitesForEmail(ctx, trx, userId, email)) === 0) throw new Refuse('denied', false, false);
    return { userId, rule: 5 };
  }

  // 5b. Google group / linked domain (checked by the caller before this transaction: no network calls in here).
  if (admitsByGoogle(google)) return { userId: await create(false), rule: '5b' };

  // 6. Bootstrap admin. Race-safe without locks: users.email is unique and only this one email qualifies,
  // so concurrent first logins can create at most one user here. Losers either lose the insert (retry → rule 4)
  // or, under READ COMMITTED, see the winner's admin here and fall through to denied. Never two admins.
  if (email === ctx.config.bootstrapAdminEmail
    && !(await trx.selectFrom('users').select('id').where('is_instance_admin', '=', 1).executeTakeFirst())) {
    return { userId: await create(true), rule: 6 };
  }

  throw new Refuse('denied', false, false);
}

/**
 * Under Postgres READ COMMITTED each SELECT takes a new snapshot, so a concurrent login committing mid-transaction can
 * turn an absent identity/user at rules 1 & 4 into a spurious refusal later in decide(). Re-check on committed state.
 */
async function racedUnderReadCommitted(ctx: Ctx, claims: LoginClaims, email: string | undefined, e: Refuse): Promise<boolean> {
  if (!e.sawKnown) {
    const idn = await ctx.db.selectFrom('identities').select('id')
      .where('issuer', '=', claims.iss).where('subject', '=', claims.sub).executeTakeFirst();
    if (idn) return true;
  }
  if (!e.sawExistingUser && email) {
    const usr = await ctx.db.selectFrom('users').select('id').where('email', '=', email).executeTakeFirst();
    if (usr) return true;
  }
  return false;
}

/**
 * A user created ahead of their first login (CLI create-admin / create-entity, or invited after being created):
 * no identity yet, and a reason to exist — instance admin, entity member, or a pending invite.
 * A password account (no SSO identity yet) counts exactly when its email is verified.
 */
async function isPreProvisioned(trx: Transaction<DB>, u: { id: string; is_instance_admin: number; email_verified_at: string | null }, email: string): Promise<boolean> {
  // The built-in docs owner looks pre-provisioned (entity admin, no identity) but must never get a login:
  // its address is the same on every install, and some IdPs vouch for addresses they never checked.
  if (u.id === (await getSetting(trx, DOCS_KEYS.systemUser))) return false;
  // Service accounts (API tokens only) are never bound to a login, whatever an IdP claims about their address.
  if ((await trx.selectFrom('users').select('kind').where('id', '=', u.id).executeTakeFirst())?.kind === 'service') return false;
  if (await trx.selectFrom('identities').select('id').where('user_id', '=', u.id).executeTakeFirst()) return false;
  // Two-factor on: an IdP vouching for the address must not stand in for password + code (link from a session instead).
  if ((await trx.selectFrom('totp_credentials').select('confirmed_at').where('user_id', '=', u.id).executeTakeFirst())?.confirmed_at) return false;
  // A password account binds only once its email is proven (invite, verify/reset link) — and then always.
  if (await trx.selectFrom('password_credentials').select('user_id').where('user_id', '=', u.id).executeTakeFirst()) return !!u.email_verified_at;
  if (Number(u.is_instance_admin) === 1) return true;
  if (await trx.selectFrom('entity_members').select('user_id').where('user_id', '=', u.id).executeTakeFirst()) return true;
  return !!(await trx.selectFrom('invites').select('id')
    .where('email', '=', email).where('accepted_at', 'is', null).where('expires_at', '>', new Date().toISOString()).executeTakeFirst());
}
