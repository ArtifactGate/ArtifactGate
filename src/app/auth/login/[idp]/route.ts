import type { NextRequest } from 'next/server';
import { clientIp } from '@/auth/client-ip';
import { beginLogin, LoginError } from '@/auth/oidc';
import { limitsFor, tooMany } from '@/ops/rate-limit';
import { getCtx } from '@/runtime';

// GET only starts a login attempt (no account state changes); the attempt is bound to this browser by the ag_login cookie.
export async function GET(req: NextRequest, { params }: RouteContext<'/auth/login/[idp]'>) {
  void req.url; // touch the request first: keeps this handler out of build-time prerendering (getCtx needs runtime config)
  const ctx = await getCtx();
  // Each start writes a login attempt row: cap per client IP (skipped without a trusted proxy header).
  const ip = clientIp(req.headers, ctx.config.clientIpHeader);
  const limited = ip ? limitsFor(ctx).loginStartPerIp.hit(ip) : { ok: true as const };
  if (!limited.ok) return tooMany(limited.retryAfterSec);
  try {
    const { redirectUrl, attemptCookie } = await beginLogin(ctx, { idpId: (await params).idp, returnTo: req.nextUrl.searchParams.get('returnTo') });
    return new Response(null, { status: 302, headers: { Location: redirectUrl, 'Set-Cookie': attemptCookie, 'Cache-Control': 'no-store' } });
  } catch (e) {
    if (!(e instanceof LoginError)) throw e;
    return Response.redirect(new URL(`/login?error=${e.reason}`, ctx.config.appUrl), 303);
  }
}
