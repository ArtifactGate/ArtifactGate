import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { getCtx } from '@/runtime';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { forgotPasswordForm } from '@/web/auth/auth-actions';
import { AuthCard, Field } from '@/web/page';
import { AuthForm } from '@/web/ui';

export const metadata: Metadata = { title: 'Forgot password' };

export default async function ForgotPage() {
  await connection();
  const ctx = await getCtx();
  if (!ctx.config.password) notFound();
  const back = <Link href="/login" className="justify-self-center text-xs text-muted-foreground underline-offset-4 hover:underline">Back to sign in</Link>;
  if (!ctx.config.mail) {
    return (
      <AuthCard title="Forgot password" description="This server can’t send email.">
        <Alert><AlertDescription>Ask an ArtifactGate administrator for a password reset link.</AlertDescription></Alert>
        {back}
      </AuthCard>
    );
  }
  return (
    <AuthCard title="Forgot password" description="We’ll email you a link to set a new password.">
      <AuthForm action={forgotPasswordForm}>
        <Field label="Email" htmlFor="forgot-email"><Input id="forgot-email" type="email" name="email" required autoComplete="email" /></Field>
        <Button type="submit" className="w-full">Send reset link</Button>
        {back}
      </AuthForm>
    </AuthCard>
  );
}
