import type { NextRequest } from 'next/server';
import { beginLogin, LoginError } from '@/auth/oidc';
import { getCtx } from '@/runtime';

// GET only starts a login attempt (no account state changes); the attempt is bound to this browser by the ag_login cookie.
export async function GET(req: NextRequest, { params }: RouteContext<'/auth/login/[idp]'>) {
  const ctx = await getCtx();
  try {
    const { redirectUrl, attemptCookie } = await beginLogin(ctx, { idpId: (await params).idp, returnTo: req.nextUrl.searchParams.get('returnTo') });
    return new Response(null, { status: 302, headers: { Location: redirectUrl, 'Set-Cookie': attemptCookie, 'Cache-Control': 'no-store' } });
  } catch (e) {
    if (!(e instanceof LoginError)) throw e;
    return Response.redirect(new URL(`/login?error=${e.reason}`, ctx.config.appUrl), 303);
  }
}
