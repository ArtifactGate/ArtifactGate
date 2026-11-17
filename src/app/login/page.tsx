import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { listIdps } from '@/auth/idps';
import { safeReturnTo } from '@/auth/oidc';
import { getCtx } from '@/runtime';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { AuthCard } from '@/web/page';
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
    <AuthCard title="Sign in to ArtifactGate" description="Use your organization’s account. Access is by invitation only.">
      {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      {idps.length ? idps.map((i) => (
        <Button key={i.id} variant="outline" className="w-full" asChild>
          <a href={`/auth/login/${i.id}?returnTo=${encodeURIComponent(returnTo)}`}>Continue with {i.name}</a>
        </Button>
      )) : (
        <Alert variant="destructive"><AlertDescription>No sign-in provider is configured yet. Set OIDC_ISSUER and OIDC_CLIENT_ID, then restart.</AlertDescription></Alert>
      )}
    </AuthCard>
  );
}
