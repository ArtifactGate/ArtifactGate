import type { Metadata } from 'next';
import { BadgeCheckIcon, ShieldCheckIcon } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { passwordStatus } from '@/auth/password-login';
import { twoFactorStatus } from '@/auth/two-factor';
import { getCtx } from '@/runtime';
import { beginTwoFactorForm, changePasswordForm, confirmTwoFactorForm, disableTwoFactorForm, regenerateRecoveryForm, sendVerificationForm, setPasswordForm } from '@/web/actions';
import { AccountSettingsHeader, Field, Page, Section } from '@/web/page';
import { NewPasswordFields } from '@/web/auth/password-fields';
import { currentActor, fmtDate, requireUser } from '@/web/session';
import { ActionForm } from '@/web/ui';

export const metadata: Metadata = { title: 'Account settings · Password' };

export default async function PasswordPage() {
  const user = await requireUser('/settings/password');
  const ctx = await getCtx();
  const status = await passwordStatus(ctx, currentActor(user));
  const tf = ctx.config.password && status.hasPassword ? await twoFactorStatus(ctx, currentActor(user), user.email) : null;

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
      {tf && (
        <Section
          title="Two-factor sign-in"
          description={tf.enabled
            ? `On: signing in with your password also asks for a code from your authenticator app. ${tf.recoveryLeft} recovery code${tf.recoveryLeft === 1 ? '' : 's'} left.`
            : 'Off. With it on, signing in with your password also asks for a 6-digit code from an authenticator app (e.g. Aegis, 2FAS, Google Authenticator, 1Password).'}
          action={tf.enabled ? <Badge variant="secondary"><ShieldCheckIcon />On</Badge> : undefined}
        >
          {tf.enabled ? (
            <div className="grid gap-6">
              <ActionForm action={regenerateRecoveryForm} className="grid max-w-sm gap-3">
                <p className="text-sm text-muted-foreground">New recovery codes (the old ones stop working):</p>
                <Field label="Current password" htmlFor="tf-regen-pw"><Input id="tf-regen-pw" type="password" name="password" required autoComplete="current-password" /></Field>
                <Field label="Code from the app" htmlFor="tf-regen-code"><Input id="tf-regen-code" name="code" required autoComplete="one-time-code" inputMode="numeric" maxLength={6} /></Field>
                <Button type="submit" variant="outline" className="justify-self-start">Get new recovery codes</Button>
              </ActionForm>
              <ActionForm action={disableTwoFactorForm} className="grid max-w-sm gap-3" confirm={{ title: 'Turn off two-factor sign-in?', description: 'Your password alone will sign you in again.', action: 'Turn off' }}>
                <p className="text-sm text-muted-foreground">Turn it off:</p>
                <Field label="Current password" htmlFor="tf-off-pw"><Input id="tf-off-pw" type="password" name="password" required autoComplete="current-password" /></Field>
                <Field label="Code from the app or a recovery code" htmlFor="tf-off-code"><Input id="tf-off-code" name="code" required autoComplete="one-time-code" maxLength={20} /></Field>
                <Button type="submit" variant="outline" className="justify-self-start text-destructive">Turn off two-factor</Button>
              </ActionForm>
            </div>
          ) : tf.pending ? (
            <div className="grid gap-4 sm:grid-cols-[auto_1fr] sm:items-start">
              {/* eslint-disable-next-line @next/next/no-img-element -- a generated data: URL, nothing to optimise */}
              <img src={tf.pending.qr} alt="QR code for your authenticator app" width={176} height={176} className="rounded-md border bg-white p-2" />
              <ActionForm action={confirmTwoFactorForm} className="grid max-w-sm gap-3">
                <p className="text-sm">Scan the code with your authenticator app, or enter this key: <code className="break-all rounded bg-muted px-1 font-mono text-xs">{tf.pending.key}</code></p>
                <Field label="Current password" htmlFor="tf-on-pw"><Input id="tf-on-pw" type="password" name="password" required autoComplete="current-password" /></Field>
                <Field label="6-digit code from the app" htmlFor="tf-on-code"><Input id="tf-on-code" name="code" required autoComplete="one-time-code" inputMode="numeric" maxLength={6} /></Field>
                <Button type="submit" className="justify-self-start">Turn on</Button>
              </ActionForm>
            </div>
          ) : (
            <ActionForm action={beginTwoFactorForm} className="grid max-w-sm gap-3">
              <Field label="Current password" htmlFor="tf-begin-pw"><Input id="tf-begin-pw" type="password" name="password" required autoComplete="current-password" /></Field>
              <Button type="submit" variant="outline" className="justify-self-start"><ShieldCheckIcon />Set up two-factor</Button>
            </ActionForm>
          )}
        </Section>
      )}
    </Page>
  );
}
