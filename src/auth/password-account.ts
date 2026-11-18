import crypto from 'node:crypto';
import { recordAudit } from '@/domain/audit';
import { SYSTEM, type Ctx } from '@/domain/ctx';
import { Forbidden, InvalidInput } from '@/domain/errors';
import { applyInvite } from '@/domain/invites';
import { ensureUser } from '@/domain/users';
import { sendVerification } from './password-reset';
import { checkPasswordPolicy } from './passwords';
import { hashWithCheckedPepper } from './pepper-check';

const hash = (v: string) => crypto.createHash('sha256').update(v).digest('hex');

/**
 * The only way a password account is born: from a live invite, signed out. Existing accounts must sign in to accept.
 * The email stays UNverified: the inviter always sees the link, so using it proves nothing about the mailbox. Until it
 * is verified (mailed link, or an SSO login with a verified email) no SSO login binds to it and add-by-email skips it.
 * For the same reason only THIS invite is applied; other invites for the address wait until the email is verified.
 */
export async function createAccountFromInvite(ctx: Ctx, input: { token: string; name: string; password: string }): Promise<{ userId: string }> {
  if (!ctx.config.password) throw new InvalidInput('Password sign-in is not enabled on this server.');
  const notValid = () => new InvalidInput('This invite link is not valid or has expired.', 'token');
  const inv = await ctx.db.selectFrom('invites').select(['email', 'accepted_at', 'expires_at']).where('token_hash', '=', hash(input.token)).executeTakeFirst();
  if (!inv || inv.accepted_at || Date.parse(inv.expires_at) <= Date.now()) throw notValid();
  if (await ctx.db.selectFrom('users').select('id').where('email', '=', inv.email).executeTakeFirst()) {
    throw new InvalidInput('This email already has an account. Sign in to accept the invite.', 'email');
  }
  const name = input.name.trim().slice(0, 200);
  const problem = checkPasswordPolicy(input.password, inv.email);
  if (problem) throw new InvalidInput(problem, 'password');
  const h = await hashWithCheckedPepper(ctx, input.password);

  const r = await ctx.db.transaction().execute(async (trx) => {
    const u = await ensureUser(ctx, SYSTEM, { email: inv.email, name: name || undefined }, trx);
    if (!u.created) throw new InvalidInput('This email already has an account. Sign in to accept the invite.', 'email');
    const at = new Date().toISOString();
    await trx.insertInto('password_credentials').values({ user_id: u.id, ...h, updated_at: at }).execute();
    // Re-read under the transaction: the invite may have been used or revoked meanwhile.
    const live = await trx.selectFrom('invites').selectAll().where('token_hash', '=', hash(input.token))
      .where('accepted_at', 'is', null).where('expires_at', '>', at).executeTakeFirst();
    const ok = live && await applyInvite(ctx, trx, live, u.id).catch((e) => { if (e instanceof Forbidden) return false; throw e; });
    if (!ok) throw notValid();
    await recordAudit(ctx, { actor: { userId: u.id }, action: 'password.set', targetType: 'user', targetId: u.id, metadata: { via: 'invite' } }, trx);
    return { userId: u.id };
  });
  void sendVerification(ctx, { userId: r.userId }).catch((e) => ctx.log.error({ err: (e as Error).message }, 'verification mail failed'));
  return r;
}
