import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { listIdps } from '@/auth/idps';
import { DomainError, Forbidden } from '@/domain/errors';
import { acceptInvite, inviteStatusForUser } from '@/domain/invites';
import type { Ctx } from '@/domain/ctx';
import { getCtx } from '@/runtime';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { AuthCard } from '@/web/page';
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

  const idps = user ? [] : await listIdps(await getCtx(), { enabledOnly: true });
  const returnTo = encodeURIComponent(`/invite/${token}`);
  return (
    <AuthCard
      title="You’ve been invited"
      description={user ? <>Accept to get access as <strong className="text-foreground">{user.email}</strong>.</> : 'Sign in with the account this invite was sent to.'}
    >
      {message && <Alert variant="destructive"><AlertDescription>{message}</AlertDescription></Alert>}
      {user ? (
        <>
          <form action={accept}><Button className="w-full" type="submit">Accept invite</Button></form>
          <form action="/auth/logout" method="post"><Button variant="ghost" size="sm" className="w-full" type="submit">Not you? Sign out</Button></form>
        </>
      ) : idps.length ? idps.map((i) => (
        <Button key={i.id} variant="outline" className="w-full" asChild>
          <a href={`/auth/login/${i.id}?returnTo=${returnTo}`}>Continue with {i.name}</a>
        </Button>
      )) : (
        <Alert variant="destructive"><AlertDescription>No sign-in provider is configured yet.</AlertDescription></Alert>
      )}
    </AuthCard>
  );
}
