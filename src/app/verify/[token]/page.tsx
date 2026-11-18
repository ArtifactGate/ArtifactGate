import type { Metadata } from 'next';
import { connection } from 'next/server';
import { Button } from '@/components/ui/button';
import { verifyEmailForm } from '@/web/auth-actions';
import { AuthCard } from '@/web/page';
import { AuthForm } from '@/web/ui';

export const metadata: Metadata = { title: 'Confirm email', referrer: 'no-referrer' };

/** Confirming takes a click (POST): mail scanners that prefetch links must not use the token up. */
export default async function VerifyPage({ params }: PageProps<'/verify/[token]'>) {
  await connection();
  const { token } = await params;
  return (
    <AuthCard title="Confirm your email" description="Confirm that this address belongs to you.">
      <AuthForm action={verifyEmailForm}>
        <input type="hidden" name="token" value={token} />
        <Button type="submit" className="w-full">Confirm email</Button>
      </AuthForm>
    </AuthCard>
  );
}
