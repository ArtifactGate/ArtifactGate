import type { Metadata } from 'next';
import { LinkIcon, LogOutIcon } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { listIdentities, listIdps } from '@/auth/idps';
import { getCtx } from '@/runtime';
import { signOutEverywhere } from '@/web/actions';
import { AccountSettingsHeader, Empty, Page, Row, RowList, Section } from '@/web/page';
import { fmtDate, loginErrorMessage, requireUser } from '@/web/session';

export const metadata: Metadata = { title: 'Account settings · Linked accounts' };

export default async function AccountsPage({ searchParams }: PageProps<'/settings/accounts'>) {
  const user = await requireUser('/settings/accounts');
  const ctx = await getCtx();
  const [identities, idps] = await Promise.all([listIdentities(ctx, user.userId), listIdps(ctx, { enabledOnly: true })]);
  const error = loginErrorMessage((await searchParams).error);

  return (
    <Page>
      <AccountSettingsHeader active="accounts" user={user} />
      {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}

      <Section title="Linked sign-in providers" description="Any of these signs you in to this same account." flush>
        {identities.length ? (
          <RowList>
            {identities.map((i) => (
              <Row key={i.id}>
                <div className="grid min-w-0">
                  <span className="font-medium">{i.providerName}</span>
                  <span className="truncate text-xs text-muted-foreground">{i.email || i.issuer}</span>
                </div>
                <span className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">Linked {fmtDate(i.createdAt)}</span>
              </Row>
            ))}
          </RowList>
        ) : <Empty>No providers linked.</Empty>}
        {idps.length > 0 && (
          <div className="flex flex-wrap gap-2 border-t px-(--card-spacing) py-4">
            {idps.map((i) => (
              <form key={i.id} action={`/auth/link/${i.id}`} method="post">
                <Button variant="outline" type="submit"><LinkIcon />Link {i.name}</Button>
              </form>
            ))}
          </div>
        )}
      </Section>

      <Section title="Sessions" description="Signs you out in every browser, including this one. API tokens keep working; revoke them under API tokens.">
        <form action={signOutEverywhere}>
          <Button variant="destructive" type="submit"><LogOutIcon />Sign out everywhere</Button>
        </form>
      </Section>
    </Page>
  );
}
