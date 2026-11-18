import type { Metadata } from 'next';
import { BadgeCheckIcon } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { passwordStatus } from '@/auth/password-login';
import { getCtx } from '@/runtime';
import { changePasswordForm, sendVerificationForm, setPasswordForm } from '@/web/actions';
import { AccountSettingsHeader, Field, Page, Section } from '@/web/page';
import { NewPasswordFields } from '@/web/password-fields';
import { currentActor, fmtDate, requireUser } from '@/web/session';
import { ActionForm } from '@/web/ui';

export const metadata: Metadata = { title: 'Account settings · Password' };

export default async function PasswordPage() {
  const user = await requireUser('/settings/password');
  const ctx = await getCtx();
  const status = await passwordStatus(ctx, currentActor(user));

  return (
    <Page>
      <AccountSettingsHeader active="password" user={user} />

      <Section
        title="Email"
        description={status.emailVerifiedAt ? `Confirmed ${fmtDate(status.emailVerifiedAt)}.` : 'Not confirmed yet. A confirmed email lets you also sign in with a provider that uses this address.'}
        action={status.emailVerifiedAt
          ? <Badge variant="secondary"><BadgeCheckIcon />Confirmed</Badge>
          : ctx.config.mail && (
            <ActionForm action={sendVerificationForm}>
              <Button variant="outline" size="sm" type="submit">Send confirmation email</Button>
            </ActionForm>
          )}
      >
        <p className="text-sm">{user.email}</p>
      </Section>

      {!ctx.config.password ? (
        <Section title="Password">
          <Alert><AlertDescription>Password sign-in is not enabled on this server. Sign in with a linked provider.</AlertDescription></Alert>
        </Section>
      ) : status.hasPassword ? (
        <Section title="Change password" description="Other browsers signed in to your account will be signed out.">
          <ActionForm action={changePasswordForm} className="grid max-w-sm gap-4">
            <Field label="Current password" htmlFor="pw-current">
              <Input id="pw-current" type="password" name="current" required autoComplete="current-password" />
            </Field>
            <NewPasswordFields idPrefix="pw-change" />
            <Button type="submit" className="justify-self-start">Change password</Button>
          </ActionForm>
        </Section>
      ) : (
        <Section title="Set a password" description="Sign in with your email and a password as well as your linked providers. For your security this works only within 10 minutes of signing in. Other browsers will be signed out.">
          <ActionForm action={setPasswordForm} className="grid max-w-sm gap-4">
            <NewPasswordFields idPrefix="pw-set" label="Password" />
            <Button type="submit" className="justify-self-start">Set password</Button>
          </ActionForm>
        </Section>
      )}
    </Page>
  );
}
