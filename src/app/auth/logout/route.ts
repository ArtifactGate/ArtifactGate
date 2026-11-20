import type { NextRequest } from 'next/server';
import { isSameOrigin } from '@/auth/origin';
import { clearSessionCookie, getSessionUser, revokeSession, SESSION_COOKIE } from '@/auth/sessions';
import { getCtx } from '@/runtime';

// POST only (state change); Next rejects other methods with 405.
export async function POST(req: NextRequest) {
  const ctx = await getCtx();
  // Cross-site posts can't sign people out (SameSite=Lax alone still lets top-level navigations through). Someone who
  // reached the app on another host name lands back on the app's own URL, where signing out works.
  if (!isSameOrigin(req.headers, ctx.config.appUrl)) return Response.redirect(new URL('/', ctx.config.appUrl), 303);
  const user = await getSessionUser(ctx, req.cookies.get(SESSION_COOKIE)?.value);
  if (user) await revokeSession(ctx, user.sessionId);
  return new Response(null, { status: 303, headers: { Location: new URL('/login', ctx.config.appUrl).toString(), 'Set-Cookie': clearSessionCookie(ctx.config) } });
}
