import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { connection } from 'next/server';
import { getSessionUser, SESSION_COOKIE, type SessionUser } from '@/auth/sessions';
import type { Actor } from '@/domain/ctx';
import { DomainError } from '@/domain/errors';
import { getCtx } from '@/runtime';

/** The signed-in user, or null. Always request-time: connection() keeps it (and its clock/DB reads) out of prerendering. */
export async function optionalUser(): Promise<SessionUser | null> {
  await connection();
  return getSessionUser(await getCtx(), (await cookies()).get(SESSION_COOKIE)?.value);
}

/** The signed-in user; otherwise redirects to /login, coming back to `returnTo` (the page's own path) afterwards. */
export async function requireUser(returnTo = '/'): Promise<SessionUser> {
  const user = await optionalUser();
  if (!user) redirect(`/login?returnTo=${encodeURIComponent(returnTo)}`);
  return user;
}

export const currentActor = (user: SessionUser): Actor => ({ userId: user.userId });

/** Page loads: any domain refusal (no access, wrong role, wrong kind of target) renders the 404 page. */
export async function orNotFound<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    if (e instanceof DomainError) notFound();
    throw e;
  }
}

/** Fixed copy for `?error=<code>` from the login/callback routes. Unknown codes get the generic line; query text is never rendered. */
const LOGIN_ERRORS: Record<string, string> = {
  expired: 'Your sign-in attempt expired. Please try again.',
  denied: 'Sign-in was not allowed. If you expected access, ask an administrator to invite you.',
  link_required: 'This email already has an account. Sign in with the provider you used before, then link this one under Account → Linked accounts.',
  inactive: 'This account has been deactivated. Contact an administrator.',
  rate_limited: 'Too many sign-in attempts from your network. Wait a minute, then try again.',
  provider: 'The sign-in provider is unavailable right now. Please try again later.',
  single_user_host: 'Single-user mode only signs in at the address in APP_URL. Open the app there.',
  single_user_exposed: 'Single-user mode is off: this server can be reached from other machines. Restart it on this machine only (next start -H 127.0.0.1).',
  single_user_inactive: 'The local account has been deactivated.',
};
export const loginErrorMessage = (code: unknown): string | null =>
  typeof code === 'string' && code ? (Object.hasOwn(LOGIN_ERRORS, code) ? LOGIN_ERRORS[code] : 'Sign-in failed. Please try again.') : null;

export const fmtDate = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString('en', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }) : '-';
export const isPast = (iso: string | null) => !!iso && Date.parse(iso) <= Date.now();
