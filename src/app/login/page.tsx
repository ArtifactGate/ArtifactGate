import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { listIdps } from '@/auth/idps';
import { safeReturnTo } from '@/auth/oidc';
import { getCtx } from '@/runtime';
import { loginErrorMessage, optionalUser } from '@/web/session';

export const metadata: Metadata = { title: 'Sign in' };

export default async function LoginPage({ searchParams }: PageProps<'/login'>) {
  const sp = await searchParams;
  const returnTo = safeReturnTo(typeof sp.returnTo === 'string' ? sp.returnTo : null);
  if (await optionalUser()) {
    // Already signed in: a login error here comes from linking another provider, which is reported on the accounts page.
    redirect(typeof sp.error === 'string' && loginErrorMessage(sp.error) ? `/settings/accounts?error=${encodeURIComponent(sp.error)}` : returnTo);
  }
  const idps = await listIdps(await getCtx(), { enabledOnly: true });
  const error = loginErrorMessage(sp.error);
  return (
    <main className="auth">
      <div className="card">
        <div className="card-body">
          <div>
            <h1>Sign in to ArtifactGate</h1>
            <p className="lead">Use your organization’s account.</p>
          </div>
          {error && <p className="alert alert-error" role="alert">{error}</p>}
          {idps.length ? (
            <div className="providers">
              {idps.map((i) => (
                <a key={i.id} className="btn btn-block" href={`/auth/login/${i.id}?returnTo=${encodeURIComponent(returnTo)}`}>
                  Continue with {i.name}
                </a>
              ))}
            </div>
          ) : (
            <p className="alert alert-error">No sign-in provider is configured yet. Set OIDC_ISSUER and OIDC_CLIENT_ID, then restart.</p>
          )}
          <p className="fine">Access is by invitation only.</p>
        </div>
      </div>
    </main>
  );
}
