import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { listIdps } from '@/auth/idps';
import { safeReturnTo } from '@/auth/oidc';
import { getCtx } from '@/runtime';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import { passwordLoginForm } from '@/web/auth-actions';
import { AuthCard, Field } from '@/web/page';
import { loginErrorMessage, optionalUser } from '@/web/session';
import { AuthForm, KeepInput } from '@/web/ui';

export const metadata: Metadata = { title: 'Sign in' };

const NOTICES: Record<string, string> = { password_reset: 'Your password was changed. Sign in with the new one.' };

export default async function LoginPage({ searchParams }: PageProps<'/login'>) {
  const sp = await searchParams;
  const returnTo = safeReturnTo(typeof sp.returnTo === 'string' ? sp.returnTo : null);
  if (await optionalUser()) {
    // Already signed in: a login error here comes from linking another provider, which is reported on the accounts page.
    redirect(typeof sp.error === 'string' && loginErrorMessage(sp.error) ? `/settings/accounts?error=${encodeURIComponent(sp.error)}` : returnTo);
  }
  const ctx = await getCtx();
  // Single-user mode: signed in automatically (src/auth/single-user.ts); a refusal comes back here as ?error=.
  if (ctx.config.singleUserEmail && typeof sp.error !== 'string') redirect(`/login/local?returnTo=${encodeURIComponent(returnTo)}`);
  const idps = await listIdps(ctx, { enabledOnly: true });
  const passwords = !!ctx.config.password;
  const error = loginErrorMessage(sp.error);
  const notice = typeof sp.notice === 'string' && Object.hasOwn(NOTICES, sp.notice) ? NOTICES[sp.notice] : null;
  return (
    <AuthCard title="Sign in to ArtifactGate" description="Access is by invitation only.">
      {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      {notice && <Alert><AlertDescription>{notice}</AlertDescription></Alert>}
      {passwords && (
        <AuthForm action={passwordLoginForm}>
          <input type="hidden" name="returnTo" value={returnTo} />
          <Field label="Email" htmlFor="login-email">
            <KeepInput id="login-email" type="email" name="email" required autoComplete="username" />
          </Field>
          <Field label="Password" htmlFor="login-password">
            <Input id="login-password" type="password" name="password" required autoComplete="current-password" />
          </Field>
          <Button type="submit" className="w-full">Sign in</Button>
          <Link href="/forgot" className="justify-self-center text-xs text-muted-foreground underline-offset-4 hover:underline">Forgot password?</Link>
        </AuthForm>
      )}
      {passwords && idps.length > 0 && (
        <div className="flex items-center gap-3 text-xs text-muted-foreground"><Separator className="flex-1" />or<Separator className="flex-1" /></div>
      )}
      {idps.map((i) => (
        <Button key={i.id} variant="outline" className="w-full" asChild>
          <a href={`/auth/login/${i.id}?returnTo=${encodeURIComponent(returnTo)}`}>Continue with {i.name}</a>
        </Button>
      ))}
      {!passwords && !idps.length && (
        <Alert variant="destructive"><AlertDescription>No way to sign in is configured yet. Set OIDC_ISSUER and OIDC_CLIENT_ID, or PASSWORD_PEPPER, then restart.</AlertDescription></Alert>
      )}
    </AuthCard>
  );
}
