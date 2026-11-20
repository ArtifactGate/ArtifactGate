import type { NextRequest } from 'next/server';
import { admitLogin } from '@/auth/admission';
import { applyGoogleAccess, checkGoogleAccess, type GoogleAccess } from '@/auth/google-access';
import { clearLoginCookie, completeLogin, LOGIN_COOKIE, LoginError } from '@/auth/oidc';
import { createSession, getSessionUser, revokeSessionCookie, SESSION_COOKIE, sessionCookie } from '@/auth/sessions';
import { getCtx } from '@/runtime';

// GET is forced by the OIDC redirect; the single-use, cookie-bound login attempt (state + PKCE) is the CSRF guard.
export async function GET(req: NextRequest) {
  void req.url; // touch the request first: keeps this handler out of build-time prerendering (getCtx needs runtime config)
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
    // Google groups / linked domains: network checks happen before admission's transaction; failures never block a login.
    const google: GoogleAccess = await checkGoogleAccess(ctx, login.claims).catch((e) => {
      ctx.log.error({ err: String(e) }, 'Google access check failed');
      return { grants: [], cachedGrantIds: [], domainEntityIds: [] };
    });
    const r = await admitLogin(ctx, { ...login, google });
    if ('refused' in r) return redirect(`/login?error=${r.refused}`);
    await applyGoogleAccess(ctx, r.userId, login.claims, google).catch((e) => ctx.log.error({ err: String(e) }, 'applying Google access failed'));
    if (login.linkUserId) return redirect(login.returnTo);
    // Signing in while signed in (maybe as someone else): the old session must not outlive its cookie.
    await revokeSessionCookie(ctx, req.cookies.get(SESSION_COOKIE)?.value);
    const s = await createSession(ctx, r.userId);
    return redirect(login.returnTo, sessionCookie(ctx.config, s.cookieValue, s.expiresAt));
  } catch (e) {
    if (e instanceof LoginError) return redirect(`/login?error=${e.reason}`);
    // Anything unexpected: logged, and the person lands on the sign-in page with the attempt cookie cleared (not a bare 500).
    ctx.log.error({ err: e instanceof Error ? e.stack : String(e) }, 'login callback failed');
    return redirect('/login?error=failed');
  }
}
