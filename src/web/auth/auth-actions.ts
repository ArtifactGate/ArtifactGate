import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { clientIp } from '@/auth/client-ip';
import { safeReturnTo } from '@/auth/oidc';
import { createAccountFromInvite } from '@/auth/password-account';
import { passwordLogin } from '@/auth/password-login';
import { requestPasswordReset, resetPassword, verifyEmail } from '@/auth/password-reset';
import { createSession, revokeSessionCookie, SESSION_COOKIE } from '@/auth/sessions';
import { completeChallenge, hasTwoFactor, startChallenge } from '@/auth/two-factor';
import type { Ctx } from '@/domain/ctx';
import { DomainError } from '@/domain/errors';
import { getCtx } from '@/runtime';
import { confirmedPassword, type ActionState } from '../actions';

/*
 * Signed-out forms (sign in, forgot, reset, verify, create account from an invite). Same shape as actions.ts:
 * testable cores plus inline server functions; Next's server-action Origin check guards them against CSRF.
 */

const str = (fd: FormData, k: string) => String(fd.get(k) ?? '').trim();

const LOGIN_REFUSALS = {
  invalid: 'Email or password is incorrect.',
  locked: 'Too many attempts. Try again in 15 minutes.',
  disabled: 'Password sign-in is not enabled on this server.',
} as const;

export async function passwordLoginAction(ctx: Ctx, fd: FormData, ip: string | null): Promise<{ userId: string } | { error: string }> {
  const r = await passwordLogin(ctx, { email: str(fd, 'email'), password: String(fd.get('password') ?? ''), ip });
  return 'refused' in r ? { error: LOGIN_REFUSALS[r.refused] } : r;
}

export async function forgotPasswordAction(ctx: Ctx, fd: FormData, ip: string | null): Promise<{ ok: string }> {
  await requestPasswordReset(ctx, { email: str(fd, 'email'), ip });
  return { ok: 'If an account exists for that email, we sent a link to reset the password. It works for 1 hour.' };
}

export const resetPasswordAction = async (ctx: Ctx, fd: FormData) => resetPassword(ctx, { token: str(fd, 'token'), password: confirmedPassword(fd) });
export const verifyEmailAction = async (ctx: Ctx, fd: FormData) => verifyEmail(ctx, str(fd, 'token'), str(fd, 'password'));
export const inviteAccountAction = async (ctx: Ctx, fd: FormData) =>
  createAccountFromInvite(ctx, { token: str(fd, 'token'), name: str(fd, 'name'), password: confirmedPassword(fd) });

// ── server functions ────────────────────────────────────────────────────────

const ip = async (ctx: Ctx) => clientIp(await headers(), ctx.config.clientIpHeader);

async function signIn(ctx: Ctx, userId: string) {
  const jar = await cookies();
  await revokeSessionCookie(ctx, jar.get(SESSION_COOKIE)?.value); // the browser's previous session ends with this sign-in
  const s = await createSession(ctx, userId);
  jar.set(SESSION_COOKIE, s.cookieValue, {
    httpOnly: true, sameSite: 'lax', path: '/', secure: ctx.config.appUrl.startsWith('https://'), expires: new Date(s.expiresAt),
  });
}

/** Runs a core; domain errors become the form's message, anything else is logged and hidden. */
async function attempt<T>(ctx: Ctx, f: () => Promise<T>): Promise<{ value: T } | { error: string }> {
  try {
    return { value: await f() };
  } catch (e) {
    if (e instanceof DomainError) return { error: e.message };
    ctx.log.error({ err: JSON.stringify(e instanceof Error ? e.message : String(e)) }, 'auth form failed');
    return { error: 'Something went wrong' };
  }
}

export async function passwordLoginForm(_: ActionState, fd: FormData): Promise<ActionState> {
  'use server';
  const ctx = await getCtx();
  const r = await passwordLoginAction(ctx, fd, await ip(ctx));
  if ('error' in r) return r;
  const returnTo = safeReturnTo(str(fd, 'returnTo') || '/');
  if (await hasTwoFactor(ctx, r.userId)) {
    // Password right; no session until the code is in. The challenge lives in a short, httpOnly cookie for /login.
    const token = await startChallenge(ctx, r.userId);
    (await cookies()).set(MFA_COOKIE, token, { httpOnly: true, sameSite: 'lax', path: '/login', maxAge: 300, secure: ctx.config.appUrl.startsWith('https://') });
    redirect(`/login/2fa?returnTo=${encodeURIComponent(returnTo)}`);
  }
  await signIn(ctx, r.userId);
  redirect(returnTo);
}

export const MFA_COOKIE = 'ag_mfa';

export async function twoFactorLoginForm(_: ActionState, fd: FormData): Promise<ActionState> {
  'use server';
  const ctx = await getCtx();
  const jar = await cookies();
  const clientAddr = await ip(ctx);
  const r = await attempt(ctx, () => completeChallenge(ctx, { token: jar.get(MFA_COOKIE)?.value ?? '', code: str(fd, 'code'), ip: clientAddr }));
  if ('error' in r) return r;
  jar.delete({ name: MFA_COOKIE, path: '/login' });
  await signIn(ctx, r.value.userId);
  redirect(safeReturnTo(str(fd, 'returnTo') || '/'));
}

export async function forgotPasswordForm(_: ActionState, fd: FormData): Promise<ActionState> {
  'use server';
  const ctx = await getCtx();
  return forgotPasswordAction(ctx, fd, await ip(ctx));
}

export async function resetPasswordForm(_: ActionState, fd: FormData): Promise<ActionState> {
  'use server';
  const ctx = await getCtx();
  const r = await attempt(ctx, () => resetPasswordAction(ctx, fd));
  if ('error' in r) return r;
  redirect('/login?notice=password_reset');
}

export async function verifyEmailForm(_: ActionState, fd: FormData): Promise<ActionState> {
  'use server';
  const ctx = await getCtx();
  const r = await attempt(ctx, () => verifyEmailAction(ctx, fd));
  return 'error' in r ? r : { ok: 'Thanks, your email is confirmed.' };
}

export async function inviteAccountForm(_: ActionState, fd: FormData): Promise<ActionState> {
  'use server';
  const ctx = await getCtx();
  const r = await attempt(ctx, () => inviteAccountAction(ctx, fd));
  if ('error' in r) return r;
  await signIn(ctx, r.value.userId);
  redirect(`/invite/${encodeURIComponent(str(fd, 'token'))}`); // the invite page forwards to what it shares
}
