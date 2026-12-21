import { afterEach, describe, expect, it, vi } from 'vitest';

/** Mail goes out un-awaited (no timing oracle): wait until exactly `n` have arrived instead of sleeping a fixed time. */
const mails = (sent: unknown[], n: number) => vi.waitFor(() => expect(sent).toHaveLength(n), { timeout: 5000, interval: 10 });
/** Waits until a mail carrying a /verify/ link has arrived (other mails, e.g. invites, may be there too). */
const verifyMail = (sent: { text: string }[]) => vi.waitFor(() => expect(sent.some((m) => m.text.includes('/verify/'))).toBe(true), { timeout: 5000, interval: 10 });
import { testCtx, seed } from '../helpers/seed';
import { adminResetLink, requestPasswordReset, resetPassword, sendVerification, verifyEmail } from '@/auth/password-reset';
import { passwordLogin } from '@/auth/password-login';
import { sendMail, type MailMessage } from '@/auth/mailer';
import { createSession, getSessionUser } from '@/auth/sessions';
import { authenticateBearer, createApiToken } from '@/auth/tokens';
import { createInvite } from '@/domain/invites';
import type { Ctx } from '@/domain/ctx';
import type { Config } from '@/config';

let cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const c of cleanups.reverse()) await c(); cleanups = []; });

const PW = 'violet tram 42 umbrella';
let n = 0;
const setup = async (opts: { mail?: boolean; failMail?: boolean; over?: Partial<Config> } = {}) => {
  const sent: MailMessage[] = [];
  const t = await testCtx({ ...(opts.mail && { mail: { url: 'smtp://mail.test', from: 'AG <ag@x.com>' } }), ...opts.over });
  cleanups.push(t.cleanup);
  const ctx: Ctx = { ...t.ctx, mailer: { sendMail: async (m: MailMessage) => { if (opts.failMail) throw new Error('smtp down'); sent.push(m); } } };
  const id = `rs${++n}${Date.now()}`;
  const s = seed(ctx.db);
  await s.user(id);
  await s.user('boss', { admin: true });
  return { ctx, s, id, email: `${id}@x.com`, ip: `10.9.${n}.1`, sent };
};
const linkIn = (m: MailMessage, kind: string) => m.text.match(new RegExp(`http\\S+/${kind}/(\\S+)`))![1];
const audits = (ctx: Ctx, action: string) => ctx.db.selectFrom('audit_events').selectAll().where('action', '=', action).execute();
const verifiedAt = async (ctx: Ctx, id: string) => (await ctx.db.selectFrom('users').select('email_verified_at').where('id', '=', id).executeTakeFirstOrThrow()).email_verified_at;

describe('sendMail', () => {
  it('returns false and sends nothing when SMTP is not configured', async () => {
    const { ctx, sent } = await setup();
    expect(await sendMail(ctx, { to: 'a@x.com', subject: 's', text: 't' })).toBe(false);
    expect(sent).toEqual([]);
  });
  it('sends from MAIL_FROM; a transport failure returns false (logged, not thrown)', async () => {
    const ok = await setup({ mail: true });
    expect(await sendMail(ok.ctx, { to: 'a@x.com', subject: 's', text: 't' })).toBe(true);
    expect(ok.sent[0]).toMatchObject({ from: 'AG <ag@x.com>', to: 'a@x.com' });
    const bad = await setup({ mail: true, failMail: true });
    expect(await sendMail(bad.ctx, { to: 'a@x.com', subject: 's', text: 't' })).toBe(false);
  });
});

describe('forgot / reset password', () => {
  it('known email gets a link; reset sets the password, verifies the email, revokes sessions; token is single-use', async () => {
    const { ctx, id, email, ip, sent } = await setup({ mail: true });
    const s = await createSession(ctx, id);
    await requestPasswordReset(ctx, { email: email.toUpperCase(), ip });
    await mails(sent, 1); // mail is sent in the background
    expect(sent).toHaveLength(1);
    const token = linkIn(sent[0], 'reset');
    expect(token).toMatch(/^agr_/);
    await expect(resetPassword(ctx, { token, password: 'short' })).rejects.toThrow(/at least 12/);
    await resetPassword(ctx, { token, password: PW }); // policy failure above did not burn the token
    expect(await verifiedAt(ctx, id)).not.toBeNull();
    expect(await getSessionUser(ctx, s.cookieValue)).toBeNull();
    expect(await passwordLogin(ctx, { email, password: PW, ip })).toEqual({ userId: id });
    await expect(resetPassword(ctx, { token, password: PW })).rejects.toThrow(/not valid/);
    expect(await audits(ctx, 'password.reset.completed')).toHaveLength(1);
  });

  it('every reset (mailed or admin link, verified already or not) revokes the user\'s API tokens', async () => {
    const { ctx, id } = await setup();
    for (const round of [1, 2]) {
      const { token: live } = await createApiToken(ctx, { userId: id }, { name: `agent ${round}`, scope: 'write' });
      expect(await authenticateBearer(ctx, `Bearer ${live}`)).toBeTruthy();
      const link = await adminResetLink(ctx, { userId: 'boss' }, id);
      await resetPassword(ctx, { token: link.split('/reset/')[1], password: PW });
      expect(await authenticateBearer(ctx, `Bearer ${live}`)).toBeNull();
    }
    expect((await audits(ctx, 'password.reset.completed')).map((a) => JSON.parse(a.metadata).tokensRevoked)).toEqual([1, 1]);
  });

  it('unknown email: same (void) result, no mail', async () => {
    const { ctx, ip, sent } = await setup({ mail: true });
    await expect(requestPasswordReset(ctx, { email: 'ghost@x.com', ip })).resolves.toBeUndefined();
    await expect(requestPasswordReset(ctx, { email: 'garbage', ip })).resolves.toBeUndefined();
    await new Promise((r) => setTimeout(r, 100)); // nothing may arrive: give a background send time to show up
    expect(sent).toEqual([]);
  });

  it('deactivated users get no link and cannot use an earlier one', async () => {
    const { ctx, id, email, ip, sent } = await setup({ mail: true });
    const url = await adminResetLink(ctx, { userId: 'boss' }, id);
    await ctx.db.updateTable('users').set({ status: 'deactivated' }).where('id', '=', id).execute();
    await requestPasswordReset(ctx, { email, ip });
    await new Promise((r) => setTimeout(r, 100)); // nothing may arrive: give a background send time to show up
    expect(sent).toEqual([]);
    await expect(resetPassword(ctx, { token: url.split('/reset/')[1], password: PW })).rejects.toThrow(/not valid/);
  });

  it('throttled: 3 per hour per email from one place; others elsewhere can\'t use up that budget; 10 per hour per email overall', async () => {
    const { ctx, email, sent } = await setup({ mail: true });
    const mine = `172.17.${n}.1`;
    for (let i = 0; i < 5; i++) await requestPasswordReset(ctx, { email, ip: mine });
    await mails(sent, 3);
    expect(sent).toHaveLength(3);
    for (let i = 0; i < 20; i++) await requestPasswordReset(ctx, { email, ip: `172.18.${n}.${i}` }); // a stranger, many IPs
    await mails(sent, 8);
    // Mailbox ceiling (10/hour per email) counts every request, the 2 refused ones above too: 5 more get through.
    expect(sent).toHaveLength(8);
  });

  it('without a trusted client IP: 3 per hour per email', async () => {
    const { ctx, email, sent } = await setup({ mail: true });
    for (let i = 0; i < 5; i++) await requestPasswordReset(ctx, { email, ip: null });
    await mails(sent, 3);
    expect(sent).toHaveLength(3);
  });

  it('a completed reset clears the sign-in lockout for that email', async () => {
    const { ctx, id, email } = await setup({ mail: true });
    for (let i = 0; i < 5; i++) await passwordLogin(ctx, { email, password: 'wrong wrong wrong', ip: null });
    expect(await passwordLogin(ctx, { email, password: PW, ip: null })).toEqual({ refused: 'locked' });
    const link = await adminResetLink(ctx, { userId: 'boss' }, id);
    await resetPassword(ctx, { token: link.split('/reset/')[1], password: PW });
    expect(await passwordLogin(ctx, { email, password: PW, ip: null })).toEqual({ userId: id });
  });

  it('a missing pepper during reset is a clear error, not a crash, and keeps the link', async () => {
    const { ctx, id } = await setup();
    const link = await adminResetLink(ctx, { userId: 'boss' }, id);
    await ctx.db.insertInto('password_peppers').values({ version: ctx.config.password!.version, fingerprint: 'not-this-pepper', created_at: new Date().toISOString() } as never)
      .onConflict((oc) => oc.column('version').doUpdateSet({ fingerprint: 'not-this-pepper' } as never)).execute();
    await expect(resetPassword(ctx, { token: link.split('/reset/')[1], password: PW })).rejects.toThrow(/temporarily unavailable/);
  });

  it('a new reset link invalidates the previous one; expired links are refused', async () => {
    const { ctx, id } = await setup();
    const first = (await adminResetLink(ctx, { userId: 'boss' }, id)).split('/reset/')[1];
    const second = (await adminResetLink(ctx, { userId: 'boss' }, id)).split('/reset/')[1];
    await expect(resetPassword(ctx, { token: first, password: PW })).rejects.toThrow(/not valid/);
    await ctx.db.updateTable('auth_tokens').set({ expires_at: new Date(Date.now() - 1000).toISOString() }).execute();
    await expect(resetPassword(ctx, { token: second, password: PW })).rejects.toThrow(/not valid/);
  });

  it('adminResetLink is instance-admin only and never via an API token', async () => {
    const { ctx, s, id } = await setup();
    await s.user('mallory');
    await expect(adminResetLink(ctx, { userId: 'mallory' }, id)).rejects.toThrow(/instance admins/);
    await expect(adminResetLink(ctx, { userId: 'boss', tokenId: 't' }, id)).rejects.toThrow(/instance admins/);
    expect(await adminResetLink(ctx, { userId: 'boss' }, id)).toMatch(/^http:\/\/localhost:3000\/reset\/agr_/);
  });

  it('a verify token cannot be used as a reset token', async () => {
    const { ctx, id, sent } = await setup({ mail: true });
    await sendVerification(ctx, { userId: id });
    await expect(resetPassword(ctx, { token: linkIn(sent[0], 'verify'), password: PW })).rejects.toThrow(/not valid/);
  });
});

describe('email verification', () => {
  it('sends a verify link; using it marks the email verified once', async () => {
    const { ctx, id, sent } = await setup({ mail: true });
    expect(await sendVerification(ctx, { userId: id })).toBe(true);
    const token = linkIn(sent[0], 'verify');
    expect(token).toMatch(/^agv_/);
    await verifyEmail(ctx, token);
    expect(await verifiedAt(ctx, id)).not.toBeNull();
    await expect(verifyEmail(ctx, token)).rejects.toThrow(/not valid/);
    expect(await audits(ctx, 'email.verified')).toHaveLength(1);
  });
  it('without SMTP nothing is sent', async () => {
    const { ctx, id } = await setup();
    expect(await sendVerification(ctx, { userId: id })).toBe(false);
  });
});

describe('invites by email', () => {
  it('createInvite mails the link when SMTP is configured', async () => {
    const { ctx, s, sent } = await setup({ mail: true });
    await s.entity('acme', 'boss');
    await s.member('acme', 'boss', 'admin');
    const r = await createInvite(ctx, { userId: 'boss' }, { email: 'new@x.com', scope: 'entity', targetId: 'acme', role: 'member' });
    expect(r.emailed).toBe(true);
    expect(sent[0].to).toBe('new@x.com');
    expect(sent[0].text).toContain(r.url);
  });
  it('without SMTP (or on failure) emailed=false and the link is still returned', async () => {
    const { ctx, s } = await setup({ mail: true, failMail: true });
    await s.entity('acme', 'boss');
    await s.member('acme', 'boss', 'admin');
    const r = await createInvite(ctx, { userId: 'boss' }, { email: 'new@x.com', scope: 'entity', targetId: 'acme', role: 'member' });
    expect(r).toMatchObject({ emailed: false, url: expect.stringContaining('/invite/agi_') });
  });
});

describe('createAccountFromInvite', async () => {
  const { createAccountFromInvite } = await import('@/auth/password-account');
  const ready = async () => {
    const t = await setup();
    await t.s.entity('acme', 'boss');
    await t.s.member('acme', 'boss', 'admin');
    const inv = await createInvite(t.ctx, { userId: 'boss' }, { email: 'New.Person@x.com', scope: 'entity', targetId: 'acme', role: 'member' });
    return { ...t, token: inv.url.split('/invite/')[1] };
  };

  it('creates an (unverified) password account, accepts the invite, can then sign in', async () => {
    const { ctx, token, ip } = await ready();
    const { userId } = await createAccountFromInvite(ctx, { token, name: 'New Person', password: PW });
    const u = await ctx.db.selectFrom('users').selectAll().where('id', '=', userId).executeTakeFirstOrThrow();
    expect(u).toMatchObject({ email: 'new.person@x.com', name: 'New Person' });
    expect(u.email_verified_at).toBeNull();
    expect(await ctx.db.selectFrom('entity_members').select('role').where('user_id', '=', userId).execute()).toEqual([{ role: 'member' }]);
    expect(await passwordLogin(ctx, { email: 'new.person@x.com', password: PW, ip })).toEqual({ userId });
    await expect(createAccountFromInvite(ctx, { token, name: 'X', password: PW })).rejects.toThrow(/not valid/);
  });

  it('weak password → error and nothing created', async () => {
    const { ctx, token } = await ready();
    await expect(createAccountFromInvite(ctx, { token, name: 'N', password: 'new.person-123456' })).rejects.toThrow(/email name/);
    expect(await ctx.db.selectFrom('users').select('id').where('email', '=', 'new.person@x.com').execute()).toEqual([]);
  });

  it('email that already has an account → must sign in instead (no takeover)', async () => {
    const { ctx, token } = await ready();
    await ctx.db.insertInto('users').values({ id: 'np', email: 'new.person@x.com', name: 'np', status: 'active', is_instance_admin: 0, created_at: new Date().toISOString() }).execute();
    await expect(createAccountFromInvite(ctx, { token, name: 'X', password: PW })).rejects.toThrow(/already has an account/);
    expect(await ctx.db.selectFrom('password_credentials').selectAll().execute()).toEqual([]);
  });

  it('bad, expired or used token → not valid; password login off → refused', async () => {
    const { ctx, token } = await ready();
    await expect(createAccountFromInvite(ctx, { token: 'agi_nope', name: 'X', password: PW })).rejects.toThrow(/not valid/);
    await ctx.db.updateTable('invites').set({ expires_at: new Date(Date.now() - 1000).toISOString() }).execute();
    await expect(createAccountFromInvite(ctx, { token, name: 'X', password: PW })).rejects.toThrow(/not valid/);
    await expect(createAccountFromInvite({ ...ctx, config: { ...ctx.config, password: undefined } }, { token, name: 'X', password: PW })).rejects.toThrow(/not enabled/);
  });

});

describe('review fixes', async () => {
  const { createAccountFromInvite } = await import('@/auth/password-account');
  const { admitLogin } = await import('@/auth/admission');
  const { findUserIdByEmail } = await import('@/domain/users');

  it('C1: an inviter who uses their own invite link gets an UNverified account; later SSO with that email → link_required', async () => {
    const { ctx, s } = await setup();
    await s.entity('acme', 'boss');
    await s.member('acme', 'boss', 'admin');
    await ctx.db.insertInto('identity_providers').values({ id: 'g', kind: 'google', name: 'G', issuer: 'https://accounts.google.com', client_id: 'c', client_secret_enc: 'x', enabled: 1, created_at: new Date().toISOString() }).execute();
    const inv = await createInvite(ctx, { userId: 'boss' }, { email: 'newhire@corp.com', scope: 'entity', targetId: 'acme', role: 'member' });
    const { userId } = await createAccountFromInvite(ctx, { token: inv.url.split('/invite/')[1], name: 'N', password: PW });
    expect(await verifiedAt(ctx, userId)).toBeNull();
    expect(await admitLogin(ctx, { idpId: 'g', claims: { iss: 'https://accounts.google.com', sub: 'real', email: 'newhire@corp.com', emailVerified: true } })).toEqual({ refused: 'link_required' });
    // other admins adding that email by name must not hand access to the squatting account
    expect(await findUserIdByEmail(ctx, 'newhire@corp.com')).toBeNull();
  });

  it('C1: invite sign-up mails a verification link when SMTP is configured', async () => {
    const { ctx, s, sent } = await setup({ mail: true });
    await s.entity('acme', 'boss');
    await s.member('acme', 'boss', 'admin');
    const inv = await createInvite(ctx, { userId: 'boss' }, { email: 'nh2@corp.com', scope: 'entity', targetId: 'acme', role: 'member' });
    sent.length = 0;
    await createAccountFromInvite(ctx, { token: inv.url.split('/invite/')[1], name: 'N', password: PW });
    await mails(sent, 1);
    expect(sent.map((m) => m.to)).toEqual(['nh2@corp.com']);
    expect(linkIn(sent[0], 'verify')).toMatch(/^agv_/);
  });

  it('C1: an admin-made reset link sets the password but does not verify the email; a mailed one does', async () => {
    const { ctx, id, email, ip, sent } = await setup({ mail: true });
    await resetPassword(ctx, { token: (await adminResetLink(ctx, { userId: 'boss' }, id)).split('/reset/')[1], password: PW });
    expect(await verifiedAt(ctx, id)).toBeNull();
    await requestPasswordReset(ctx, { email, ip });
    await mails(sent, 1);
    await resetPassword(ctx, { token: linkIn(sent[0], 'reset'), password: 'another fine pass 9' });
    expect(await verifiedAt(ctx, id)).not.toBeNull();
  });
});

describe('audit: inviter pre-creating the invitee account', async () => {
  const { createAccountFromInvite } = await import('@/auth/password-account');
  const now = () => new Date().toISOString();
  const hijacked = async () => {
    const t = await setup({ mail: true });
    await t.s.entity('acme', 'boss');
    await t.s.member('acme', 'boss', 'admin');
    const inv = await createInvite(t.ctx, { userId: 'boss' }, { email: 'victim@x.com', scope: 'entity', targetId: 'acme', role: 'member' });
    // The inviter uses their own link with a password they choose, then plants a token and an identity.
    const { userId } = await createAccountFromInvite(t.ctx, { token: inv.url.split('/invite/')[1], name: 'V', password: PW });
    await t.ctx.db.insertInto('api_tokens').values({ id: 'tok-a', user_id: userId, name: 'x', token_hash: 'h-a', scope: 'write', entity_id: null, project_id: null, last_used_at: null, expires_at: null, revoked_at: null, created_at: now() }).execute();
    await t.ctx.db.insertInto('identity_providers').values({ id: 'p', kind: 'oidc', name: 'Evil', issuer: 'https://evil', client_id: 'c', client_secret_enc: 'x', enabled: 1, created_at: now() }).execute();
    await t.ctx.db.insertInto('identities').values({ id: 'idn-a', user_id: userId, provider_id: 'p', issuer: 'https://evil', subject: 's', email: 'victim@x.com', created_at: now() }).execute();
    await verifyMail(t.sent); // background verification mail
    t.sent.length = 0;
    return { ...t, userId };
  };

  it('the verify link needs the account password: the mailbox owner cannot confirm an account someone else set up', async () => {
    const { ctx, userId, sent } = await hijacked();
    await sendVerification(ctx, { userId });
    const token = linkIn(sent[0], 'verify');
    await expect(verifyEmail(ctx, token)).rejects.toThrow(/password/);
    await expect(verifyEmail(ctx, token, 'not the password at all')).rejects.toThrow(/password/);
    expect(await verifiedAt(ctx, userId)).toBeNull();
    await verifyEmail(ctx, token, PW); // whoever chose the password AND holds the mailbox: nothing to drop
    expect(await verifiedAt(ctx, userId)).not.toBeNull();
    expect(await ctx.db.selectFrom('identities').select('id').where('user_id', '=', userId).execute()).toHaveLength(1);
  });

  it('a mailed reset (first proof) drops the password, sessions, API tokens and linked identities set up before it', async () => {
    const { ctx, userId, sent, ip } = await hijacked();
    const sid = (await createSession(ctx, userId)).cookieValue;
    await requestPasswordReset(ctx, { email: 'victim@x.com', ip });
    await mails(sent, 1);
    await resetPassword(ctx, { token: linkIn(sent[0], 'reset'), password: 'quiet lantern 77 orchard' });
    expect(await verifiedAt(ctx, userId)).not.toBeNull();
    expect(await passwordLogin(ctx, { email: 'victim@x.com', password: PW, ip })).toEqual({ refused: 'invalid' });
    expect(await getSessionUser(ctx, sid)).toBeNull();
    expect((await ctx.db.selectFrom('api_tokens').select('revoked_at').where('id', '=', 'tok-a').executeTakeFirstOrThrow()).revoked_at).not.toBeNull();
    expect(await ctx.db.selectFrom('identities').select('id').where('user_id', '=', userId).execute()).toEqual([]);
  });

  it('a reset on an already verified account keeps its identities (its API tokens go, as on every reset)', async () => {
    const { ctx, userId, sent, ip } = await hijacked();
    await ctx.db.updateTable('users').set({ email_verified_at: now() }).where('id', '=', userId).execute();
    await requestPasswordReset(ctx, { email: 'victim@x.com', ip });
    await mails(sent, 1);
    await resetPassword(ctx, { token: linkIn(sent[0], 'reset'), password: 'quiet lantern 77 orchard' });
    expect((await ctx.db.selectFrom('api_tokens').select('revoked_at').where('id', '=', 'tok-a').executeTakeFirstOrThrow()).revoked_at).not.toBeNull();
    expect(await ctx.db.selectFrom('identities').select('id').where('user_id', '=', userId).execute()).toHaveLength(1);
  });
});

describe('audit: invite sign-up must not sweep other pending invites', async () => {
  const { createAccountFromInvite } = await import('@/auth/password-account');
  const twoInvites = async () => {
    const t = await setup({ mail: true });
    await t.s.entity('acme', 'boss');
    await t.s.member('acme', 'boss', 'admin');
    await t.s.entity('other', 'boss');
    await t.s.member('other', 'boss', 'admin');
    const mine = await createInvite(t.ctx, { userId: 'boss' }, { email: 'two@x.com', scope: 'entity', targetId: 'acme', role: 'member' });
    await createInvite(t.ctx, { userId: 'boss' }, { email: 'two@x.com', scope: 'entity', targetId: 'other', role: 'admin' });
    const { userId } = await createAccountFromInvite(t.ctx, { token: mine.url.split('/invite/')[1], name: 'T', password: PW });
    await verifyMail(t.sent); // background verification mail
    t.sent.length = 0;
    return { ...t, userId };
  };
  const roles = (ctx: Ctx, userId: string) => ctx.db.selectFrom('entity_members').select(['entity_id', 'role']).where('user_id', '=', userId).orderBy('entity_id').execute();

  it('only the presented invite is applied; the rest wait for a verified email', async () => {
    const { ctx, userId, sent } = await twoInvites();
    expect(await roles(ctx, userId)).toEqual([{ entity_id: 'acme', role: 'member' }]);
    await sendVerification(ctx, { userId });
    await verifyEmail(ctx, linkIn(sent[0], 'verify'), PW);
    expect(await roles(ctx, userId)).toEqual([{ entity_id: 'acme', role: 'member' }, { entity_id: 'other', role: 'admin' }]);
  });

  it('a first mailed reset also applies the waiting invites', async () => {
    const { ctx, userId, sent, ip } = await twoInvites();
    await requestPasswordReset(ctx, { email: 'two@x.com', ip });
    await mails(sent, 1);
    await resetPassword(ctx, { token: linkIn(sent[0], 'reset'), password: 'quiet lantern 77 orchard' });
    expect(await roles(ctx, userId)).toHaveLength(2);
  });
});
