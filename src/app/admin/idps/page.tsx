import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PlusIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { listIdps } from '@/auth/idps';
import { getCtx } from '@/runtime';
import { addIdpForm, updateIdpForm } from '@/web/actions';
import { Field, Page, PageHeader, Section, SectionGrid } from '@/web/page';
import { requireUser } from '@/web/session';
import { ActionForm, CopyButton, FormSelect } from '@/web/ui';

export const metadata: Metadata = { title: 'Sign-in providers' };

export default async function IdpsPage() {
  const user = await requireUser('/admin/idps');
  if (!user.isInstanceAdmin) notFound();
  const ctx = await getCtx();
  const idps = await listIdps(ctx, { enabledOnly: false });
  const callback = `${ctx.config.appUrl}/auth/callback`;

  return (
    <Page>
      <PageHeader
        crumbs={[{ href: '/admin', label: 'Admin' }, { label: 'Sign-in providers' }]}
        title="Sign-in providers"
        description="OpenID Connect providers people can sign in with. Client secrets are write-only."
      />

      <SectionGrid>
        <Section title="Google groups and linked domains" description="Workspace group sync and domain auto-join.">
          <p className="text-sm text-muted-foreground">
            {ctx.config.google
              ? <>On. Service account <code className="font-mono text-xs">{ctx.config.google.clientEmail}</code> reads groups as <code className="font-mono text-xs">{ctx.config.google.adminSubject}</code>, every {ctx.config.groupSyncIntervalMin} minutes. Add groups on an entity’s settings or a project’s sharing page.</>
              : 'Off. Set GOOGLE_SERVICE_ACCOUNT_JSON and GOOGLE_ADMIN_SUBJECT and restart to let people grant access to Google groups and link Workspace domains.'}
          </p>
        </Section>

        <Section title="Email and password" description="Password sign-in, resets and email confirmation.">
          <p className="text-sm text-muted-foreground">
            {ctx.config.password
              ? `On. People create a password from an invite link.${ctx.config.mail ? ' Reset and confirmation emails are sent by SMTP.' : ' SMTP isn’t set: hand out reset links from a user’s admin page.'}`
              : 'Off. Set PASSWORD_PEPPER (32+ random bytes, kept secret and backed up) and restart to turn it on.'}
          </p>
        </Section>
      </SectionGrid>

      <Section title="Redirect URI" description="Paste this into the provider’s client configuration.">
        <div className="flex items-center gap-2 rounded-md border bg-muted/50 p-2">
          <code className="min-w-0 flex-1 truncate font-mono text-xs">{callback}</code>
          <CopyButton text={callback} />
        </div>
      </Section>

      {idps.map((i) => (
        <Section
          key={i.id}
          title={<span className="flex items-center gap-2">{i.name}<Badge variant={i.enabled ? 'secondary' : 'outline'}>{i.enabled ? 'enabled' : 'disabled'}</Badge></span>}
          description={<>{i.kind === 'google' ? 'Google' : 'OIDC'} · <code className="font-mono text-xs">{i.issuer}</code></>}
          action={(
            <ActionForm action={updateIdpForm}>
              <input type="hidden" name="id" value={i.id} />
              <input type="hidden" name="enabled" value={i.enabled ? '0' : '1'} />
              <Button variant={i.enabled ? 'ghost' : 'outline'} size="sm" className={i.enabled ? 'text-destructive' : undefined} type="submit">
                {i.enabled ? 'Disable' : 'Enable'}
              </Button>
            </ActionForm>
          )}
        >
          <ActionForm action={updateIdpForm} className="grid gap-4 md:grid-cols-[1fr_1fr_1fr_auto] md:items-end">
            <input type="hidden" name="id" value={i.id} />
            <Field label="Display name" htmlFor={`name-${i.id}`}><Input id={`name-${i.id}`} name="name" required defaultValue={i.name} /></Field>
            <Field label="Client ID" htmlFor={`cid-${i.id}`}><Input id={`cid-${i.id}`} name="clientId" required defaultValue={i.clientId} /></Field>
            <Field label="Client secret" htmlFor={`sec-${i.id}`}><Input id={`sec-${i.id}`} type="password" name="clientSecret" autoComplete="off" placeholder="unchanged" /></Field>
            <Button variant="outline" type="submit">Save</Button>
            <div className="flex items-center gap-2 md:col-span-4">
              <Checkbox id={`nosec-${i.id}`} name="noSecret" />
              <Label htmlFor={`nosec-${i.id}`} className="font-normal">Remove the secret (public client, PKCE only)</Label>
            </div>
          </ActionForm>
        </Section>
      ))}

      <Section title="Add a provider">
        <ActionForm action={addIdpForm} className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
            <Field label="Type" htmlFor="idp-kind"><FormSelect id="idp-kind" name="kind" defaultValue="oidc" options={[{ value: 'oidc', label: 'OIDC' }, { value: 'google', label: 'Google' }]} /></Field>
            <Field label="Display name" htmlFor="idp-name"><Input id="idp-name" name="name" required placeholder="Company SSO" /></Field>
          </div>
          <Field label="Issuer URL" htmlFor="idp-issuer" hint="Ignored for Google (uses https://accounts.google.com).">
            <Input id="idp-issuer" type="url" name="issuer" placeholder="https://auth.example.com/application/o/artifactgate/" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Client ID" htmlFor="idp-cid"><Input id="idp-cid" name="clientId" required /></Field>
            <Field label="Client secret" htmlFor="idp-secret"><Input id="idp-secret" type="password" name="clientSecret" autoComplete="off" placeholder="Empty for a public client" /></Field>
          </div>
          <div><Button type="submit"><PlusIcon />Add provider</Button></div>
        </ActionForm>
      </Section>
    </Page>
  );
}
