import type { NextRequest } from 'next/server';
import { beginLogin, LoginError } from '@/auth/oidc';
import { isSameOrigin } from '@/auth/origin';
import { getSessionUser, SESSION_COOKIE } from '@/auth/sessions';
import { getCtx } from '@/runtime';

// POST from Account → Linked accounts: starts a login that binds the new identity to the signed-in user.
export async function POST(req: NextRequest, { params }: RouteContext<'/auth/link/[idp]'>) {
  const ctx = await getCtx();
  const back = (to: string) => Response.redirect(new URL(to, ctx.config.appUrl), 303);
  // Same-origin form posts only (route handlers don't get the server-action Origin check).
  if (!isSameOrigin(req.headers, ctx.config.appUrl)) return new Response('forbidden', { status: 403 });
  const user = await getSessionUser(ctx, req.cookies.get(SESSION_COOKIE)?.value);
  if (!user) return back('/login?returnTo=%2Fsettings%2Faccounts');
  try {
    const { redirectUrl, attemptCookie } = await beginLogin(ctx, { idpId: (await params).idp, returnTo: '/settings/accounts', linkUserId: user.userId });
    return new Response(null, { status: 303, headers: { Location: redirectUrl, 'Set-Cookie': attemptCookie, 'Cache-Control': 'no-store' } });
  } catch (e) {
    if (!(e instanceof LoginError)) throw e;
    return back(`/settings/accounts?error=${e.reason}`);
  }
}
