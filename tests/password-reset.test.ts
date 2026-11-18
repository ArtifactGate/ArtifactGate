import { afterEach, describe, expect, it } from 'vitest';
import { testCtx, seed } from './helpers/seed';
import { adminResetLink, requestPasswordReset, resetPassword, sendVerification, verifyEmail } from '@/auth/password-reset';
import { passwordLogin } from '@/auth/password-login';
import { sendMail, type MailMessage } from '@/auth/mailer';
import { createSession, getSessionUser } from '@/auth/sessions';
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
    await new Promise((r) => setTimeout(r, 20)); // mail is sent in the background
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

  it('unknown email: same (void) result, no mail', async () => {
    const { ctx, ip, sent } = await setup({ mail: true });
    await expect(requestPasswordReset(ctx, { email: 'ghost@x.com', ip })).resolves.toBeUndefined();
    await expect(requestPasswordReset(ctx, { email: 'garbage', ip })).resolves.toBeUndefined();
    await new Promise((r) => setTimeout(r, 20));
    expect(sent).toEqual([]);
  });

  it('deactivated users get no link and cannot use an earlier one', async () => {
    const { ctx, id, email, ip, sent } = await setup({ mail: true });
    const url = await adminResetLink(ctx, { userId: 'boss' }, id);
    await ctx.db.updateTable('users').set({ status: 'deactivated' }).where('id', '=', id).execute();
    await requestPasswordReset(ctx, { email, ip });
    await new Promise((r) => setTimeout(r, 20));
    expect(sent).toEqual([]);
    await expect(resetPassword(ctx, { token: url.split('/reset/')[1], password: PW })).rejects.toThrow(/not valid/);
  });

  it('throttled: 3 per hour per email', async () => {
    const { ctx, email, sent } = await setup({ mail: true });
    for (let i = 0; i < 5; i++) await requestPasswordReset(ctx, { email, ip: `172.16.${n}.${i}` });
    await new Promise((r) => setTimeout(r, 20));
    expect(sent).toHaveLength(3);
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
