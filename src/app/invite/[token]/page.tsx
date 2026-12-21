import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { listIdps } from '@/auth/idps';
import { DomainError, Forbidden } from '@/domain/errors';
import { acceptInvite, inviteStatusForUser } from '@/domain/invites';
import { folderPathById } from '@/domain/folders';
import type { Ctx } from '@/domain/ctx';
import { getCtx } from '@/runtime';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import { inviteAccountForm } from '@/web/auth/auth-actions';
import { AuthCard, Field } from '@/web/page';
import { NewPasswordFields } from '@/web/auth/password-fields';
import { AuthForm, SsoLinks } from '@/web/ui';
import { optionalUser } from '@/web/session';

export const metadata: Metadata = { title: 'Invitation' };

/** Fixed copy per code; the page never renders query text. */
const ERRORS: Record<string, string> = {
  invalid: 'This invite link is not valid. Ask the person who invited you for a new one.',
  used: 'This invite has already been used by someone else.',
  expired: 'This invite has expired. Ask the person who invited you for a new one.',
  wrong_email: 'This invite was sent to a different email address. Sign in with that account to accept it.',
  inactive: 'Your account is not active. Contact an administrator.',
  not_allowed: 'This invite can no longer be accepted: sharing with people outside this organization is turned off.',
  failed: 'This invite can’t be accepted. Ask the person who invited you for a new one.',
};
// acceptInvite's refusals (src/domain/invites.ts) → code. Anything unrecognized falls back to "failed".
const CODE_BY_MESSAGE: Record<string, string> = {
  'this invite link is not valid': 'invalid',
  'this invite has already been used': 'used',
  'this invite has expired': 'expired',
  'this invite is for a different email address': 'wrong_email',
  'account is not active': 'inactive',
  'this invite is no longer valid': 'failed',
};
const codeFor = (e: DomainError) => Object.hasOwn(CODE_BY_MESSAGE, e.message) ? CODE_BY_MESSAGE[e.message] : e instanceof Forbidden ? 'not_allowed' : 'failed';
/** Where an invite this user already accepted points (signing in with an invited email accepts it automatically); null otherwise. */
async function acceptedTarget(ctx: Ctx, userId: string, token: string): Promise<string | null> {
  const s = await inviteStatusForUser(ctx, userId, token);
  if (!s?.acceptedByMe) return null;
  if (s.scope === 'entity') return s.entitySlug ? `/e/${s.entitySlug}` : '/';
  if (s.scope === 'folder') return (await folderPathById(ctx, s.targetId)) ?? '/';
  return s.scope === 'project' ? `/p/${s.targetId}` : `/a/${s.targetId}`;
}

export default async function InvitePage({ params, searchParams }: PageProps<'/invite/[token]'>) {
  const { token } = await params;
  const { error } = await searchParams;
  const user = await optionalUser();
  const message = typeof error === 'string' ? (Object.hasOwn(ERRORS, error) ? ERRORS[error] : ERRORS.failed) : null;

  async function accept() {
    'use server';
    const u = await optionalUser();
    if (!u) redirect(`/invite/${token}`);
    const ctx = await getCtx();
    let code: string | null = null;
    try {
      await acceptInvite(ctx, u.userId, token);
    } catch (e) {
      if (!(e instanceof DomainError)) throw e;
      code = codeFor(e);
    }
    // Success, or already accepted by this user earlier → go to what it shares.
    const to = await acceptedTarget(ctx, u.userId, token);
    redirect(to ?? `/invite/${token}?error=${code ?? 'failed'}`);
  }

  if (user) {
    const to = await acceptedTarget(await getCtx(), user.userId, token);
    if (to) redirect(to);
  }

  const ctx = await getCtx();
  const idps = user ? [] : await listIdps(ctx, { enabledOnly: true });
  const passwords = !user && !!ctx.config.password;
  const returnTo = encodeURIComponent(`/invite/${token}`);
  return (
    <AuthCard
      title="You’ve been invited"
      description={user ? <>Accept to get access as <strong className="text-foreground">{user.email}</strong>.</> : 'Sign in with the account this invite was sent to, or create one.'}
    >
      {message && <Alert variant="destructive"><AlertDescription>{message}</AlertDescription></Alert>}
      {user ? (
        <>
          <form action={accept}><Button className="w-full" type="submit">Accept invite</Button></form>
          <form action="/auth/logout" method="post"><Button variant="ghost" size="sm" className="w-full" type="submit">Not you? Sign out</Button></form>
        </>
      ) : (
        <>
          <SsoLinks links={idps.map((i) => ({ id: i.id, name: i.name, href: `/auth/login/${i.id}?returnTo=${returnTo}` }))} />
          {passwords && (
            <>
              <Button variant="outline" className="w-full" asChild><a href={`/login?returnTo=${returnTo}`}>Sign in with a password</a></Button>
              <div className="flex items-center gap-3 text-xs text-muted-foreground"><Separator className="flex-1" />or create an account<Separator className="flex-1" /></div>
              <AuthForm action={inviteAccountForm}>
                <input type="hidden" name="token" value={token} />
                <Field label="Your name" htmlFor="invite-name"><Input id="invite-name" name="name" required maxLength={200} autoComplete="name" /></Field>
                <NewPasswordFields idPrefix="invite" label="Password" />
                <Button type="submit" className="w-full">Create account and accept</Button>
              </AuthForm>
            </>
          )}
          {!idps.length && !passwords && <Alert variant="destructive"><AlertDescription>No way to sign in is configured yet.</AlertDescription></Alert>}
        </>
      )}
    </AuthCard>
  );
}
