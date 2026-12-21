import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { safeReturnTo } from '@/auth/oidc';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { twoFactorLoginForm } from '@/web/auth/auth-actions';
import { AuthCard, Field } from '@/web/page';
import { optionalUser } from '@/web/session';
import { AuthForm } from '@/web/ui';

export const metadata: Metadata = { title: 'Two-factor sign-in' };

export default async function TwoFactorPage({ searchParams }: PageProps<'/login/2fa'>) {
  const sp = await searchParams;
  const returnTo = safeReturnTo(typeof sp.returnTo === 'string' ? sp.returnTo : null);
  if (await optionalUser()) redirect(returnTo);
  return (
    <AuthCard title="Enter your code" description="Open your authenticator app and enter the 6-digit code for ArtifactGate, or one of your recovery codes.">
      <AuthForm action={twoFactorLoginForm}>
        <input type="hidden" name="returnTo" value={returnTo} />
        <Field label="Code" htmlFor="mfa-code">
          <Input id="mfa-code" name="code" required autoFocus autoComplete="one-time-code" inputMode="text" spellCheck={false} maxLength={20} placeholder="123456" />
        </Field>
        <Button type="submit" className="w-full">Sign in</Button>
        <Link href="/login" className="justify-self-center text-xs text-muted-foreground underline-offset-4 hover:underline">Start over</Link>
      </AuthForm>
    </AuthCard>
  );
}
