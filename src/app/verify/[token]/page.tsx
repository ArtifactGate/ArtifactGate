import type { Metadata } from 'next';
import { connection } from 'next/server';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { verifyEmailForm } from '@/web/auth/auth-actions';
import { AuthCard, Field } from '@/web/page';
import { AuthForm } from '@/web/ui';

export const metadata: Metadata = { title: 'Confirm email', referrer: 'no-referrer' };

/**
 * Confirming takes a click (POST): mail scanners that prefetch links must not use the token up.
 * A password account also needs its password, so nobody can hand the mailbox owner an account they set up.
 */
export default async function VerifyPage({ params }: PageProps<'/verify/[token]'>) {
  await connection();
  const { token } = await params;
  return (
    <AuthCard title="Confirm your email" description="Confirm that this address belongs to you.">
      <AuthForm action={verifyEmailForm}>
        <input type="hidden" name="token" value={token} />
        <Field label="Password (if you set one)" htmlFor="verify-password">
          <Input id="verify-password" type="password" name="password" autoComplete="current-password" />
        </Field>
        <Button type="submit" className="w-full">Confirm email</Button>
        <Link href="/forgot" className="justify-self-center text-sm text-muted-foreground underline-offset-4 hover:underline">Didn&apos;t set a password? Reset it instead</Link>
      </AuthForm>
    </AuthCard>
  );
}
