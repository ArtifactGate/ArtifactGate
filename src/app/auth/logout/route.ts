import type { NextRequest } from 'next/server';
import { clearSessionCookie, getSessionUser, revokeSession, SESSION_COOKIE } from '@/auth/sessions';
import { getCtx } from '@/runtime';

// POST only (state change); Next rejects other methods with 405.
export async function POST(req: NextRequest) {
  const ctx = await getCtx();
  const user = await getSessionUser(ctx, req.cookies.get(SESSION_COOKIE)?.value);
  if (user) await revokeSession(ctx, user.sessionId);
  return new Response(null, { status: 303, headers: { Location: new URL('/login', ctx.config.appUrl).toString(), 'Set-Cookie': clearSessionCookie(ctx.config) } });
}
