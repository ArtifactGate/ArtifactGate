import type { NextRequest } from 'next/server';
import { safeReturnTo } from '@/auth/oidc';
import { singleUserSignIn } from '@/auth/single-user';
import { revokeSessionCookie, SESSION_COOKIE, sessionCookie } from '@/auth/sessions';
import { getCtx } from '@/runtime';

/**
 * Single-user mode sign-in (src/auth/single-user.ts for the conditions). A GET because /login redirects here; signing
 * someone in as the one local account is all it can do, and a cross-site navigation to it gains the visitor nothing.
 */
export async function GET(req: NextRequest) {
  void req.url; // touch the request first: keeps this handler out of build-time prerendering
  const ctx = await getCtx();
  const go = (to: string, cookie?: string) => {
    const headers = new Headers({ Location: new URL(to, ctx.config.appUrl).toString(), 'Cache-Control': 'no-store' });
    if (cookie) headers.append('Set-Cookie', cookie);
    return new Response(null, { status: 303, headers });
  };
  if (!ctx.config.singleUserEmail) return go('/login');
  const returnTo = safeReturnTo(req.nextUrl.searchParams.get('returnTo'));
  const r = await singleUserSignIn(ctx, req.headers.get('host'));
  if ('refused' in r) return go(`/login?error=${r.refused}`);
  await revokeSessionCookie(ctx, req.cookies.get(SESSION_COOKIE)?.value);
  return go(returnTo, sessionCookie(ctx.config, r.cookieValue, r.expiresAt));
}
