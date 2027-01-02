import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { listApiTokens } from '@/auth/tokens';
import { getUser } from '@/domain/users';
import { getCtx } from '@/runtime';
import { adminResetLinkForm, adminResetTwoFactorForm, setTokenPermissionForm } from '@/web/actions';
import { hasTwoFactor } from '@/auth/two-factor';
import { Page, PageHeader, Section } from '@/web/page';
import { currentActor, orNotFound, requireUser } from '@/web/session';
import { TokenTable } from '@/web/tokens/token-table';
import { ActionForm } from '@/web/ui';

export const metadata: Metadata = { title: 'Admin · User' };

export default async function AdminUserPage({ params }: PageProps<'/admin/users/[userId]'>) {
  const { userId } = await params;
  const user = await requireUser(`/admin/users/${userId}`);
  if (!user.isInstanceAdmin) notFound();
  const ctx = await getCtx();
  const actor = currentActor(user);
  const u = await orNotFound(getUser(ctx, actor, userId));
  const tokens = await listApiTokens(ctx, actor, u.id);
  const twoFactor = await hasTwoFactor(ctx, u.id);

  return (
    <Page>
      <PageHeader
        crumbs={[{ href: '/admin', label: 'Admin' }, { label: u.email }]}
        title={u.name}
        description={(
          <span className="flex flex-wrap items-center gap-2">
            {u.email}
            <Badge variant={u.status === 'active' ? 'secondary' : 'destructive'}>{u.status}</Badge>
            {u.isInstanceAdmin && <Badge>instance admin</Badge>}
            {u.isService && <Badge variant="outline">service account</Badge>}
          </span>
        )}
      />

      {ctx.config.password && u.status === 'active' && !u.isService && (
        <Section
          title="Password"
          description="Make a one-time link (valid 1 hour) that lets this user set a new password. Send it to them yourself. Using it signs them out everywhere."
        >
          <ActionForm action={adminResetLinkForm}>
            <input type="hidden" name="userId" value={u.id} />
            <Button variant="outline" type="submit">Create reset link</Button>
          </ActionForm>
        </Section>
      )}

      {twoFactor && (
        <Section title="Two-factor sign-in" description="On for this user. If they lost their phone and their recovery codes, remove it: they then sign in with the password alone and can set it up again.">
          <ActionForm action={adminResetTwoFactorForm} confirm={{ title: `Remove two-factor for ${u.email}?`, description: 'Do this only after confirming who is asking.', action: 'Remove' }}>
            <input type="hidden" name="userId" value={u.id} />
            <Button variant="outline" type="submit">Remove two-factor</Button>
          </ActionForm>
        </Section>
      )}

      <Section
        title="API tokens"
        description={u.canCreateTokens ? 'This user can create personal API tokens for their agents.' : 'API tokens are turned off for this user.'}
        stackAction
        action={(
          <ActionForm
            action={setTokenPermissionForm}
            confirm={u.canCreateTokens ? { title: `Turn off API tokens for ${u.email}?`, description: 'All their current tokens are revoked and agents using them stop working. They can’t create new ones until you allow it again.', action: 'Turn off' } : undefined}
          >
            <input type="hidden" name="userId" value={u.id} />
            <input type="hidden" name="allowed" value={u.canCreateTokens ? '0' : '1'} />
            <Button variant="outline" size="sm" className={u.canCreateTokens ? 'text-destructive' : undefined} type="submit">
              {u.canCreateTokens ? 'Turn off API tokens' : 'Allow API tokens'}
            </Button>
          </ActionForm>
        )}
        flush
      >
        <TokenTable tokens={tokens} />
      </Section>
    </Page>
  );
}
