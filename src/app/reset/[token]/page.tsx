import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { getCtx } from '@/runtime';
import { Button } from '@/components/ui/button';
import { resetPasswordForm } from '@/web/auth/auth-actions';
import { AuthCard } from '@/web/page';
import { NewPasswordFields } from '@/web/auth/password-fields';
import { AuthForm } from '@/web/ui';

export const metadata: Metadata = { title: 'Set a new password', referrer: 'no-referrer' };

/** The token is checked on submit (one generic "not valid or expired" message), so this page reveals nothing about it. */
export default async function ResetPage({ params }: PageProps<'/reset/[token]'>) {
  await connection();
  if (!(await getCtx()).config.password) notFound();
  const { token } = await params;
  return (
    <AuthCard title="Set a new password" description="Every browser signed in to your account will be signed out.">
      <AuthForm action={resetPasswordForm}>
        <input type="hidden" name="token" value={token} />
        <NewPasswordFields idPrefix="reset" />
        <Button type="submit" className="w-full">Set password</Button>
      </AuthForm>
    </AuthCard>
  );
}
