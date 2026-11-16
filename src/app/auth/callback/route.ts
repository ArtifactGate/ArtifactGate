import type { NextRequest } from 'next/server';
import { admitLogin } from '@/auth/admission';
import { clearLoginCookie, completeLogin, LOGIN_COOKIE, LoginError } from '@/auth/oidc';
import { createSession, getSessionUser, SESSION_COOKIE, sessionCookie } from '@/auth/sessions';
import { getCtx } from '@/runtime';

// GET is forced by the OIDC redirect; the single-use, cookie-bound login attempt (state + PKCE) is the CSRF guard.
export async function GET(req: NextRequest) {
  const ctx = await getCtx();
  const redirect = (to: string, ...cookies: string[]) => {
    const headers = new Headers({ Location: new URL(to, ctx.config.appUrl).toString(), 'Cache-Control': 'no-store' });
    for (const c of [clearLoginCookie(ctx), ...cookies]) headers.append('Set-Cookie', c);
    return new Response(null, { status: 303, headers });
  };
  try {
    const login = await completeLogin(ctx, { callbackUrl: new URL(req.url), attemptId: req.cookies.get(LOGIN_COOKIE)?.value });
    if (login.linkUserId) {
      // Linking keeps the linker's session; it must still be theirs.
      const current = await getSessionUser(ctx, req.cookies.get(SESSION_COOKIE)?.value);
      if (current?.userId !== login.linkUserId) return redirect('/login?error=denied');
    }
    const r = await admitLogin(ctx, login);
    if ('refused' in r) return redirect(`/login?error=${r.refused}`);
    if (login.linkUserId) return redirect(login.returnTo);
    const s = await createSession(ctx, r.userId);
    return redirect(login.returnTo, sessionCookie(ctx.config, s.cookieValue, s.expiresAt));
  } catch (e) {
    if (!(e instanceof LoginError)) throw e;
    return redirect(`/login?error=${e.reason}`);
  }
}
