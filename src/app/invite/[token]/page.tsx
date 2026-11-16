import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { listIdps } from '@/auth/idps';
import { DomainError, Forbidden } from '@/domain/errors';
import { acceptInvite } from '@/domain/invites';
import { getCtx } from '@/runtime';
import { optionalUser } from '@/web/session';

export const metadata: Metadata = { title: 'Invitation' };

/** Fixed copy per code; the page never renders query text. */
const ERRORS: Record<string, string> = {
  invalid: 'This invite link is not valid. Ask the person who invited you for a new one.',
  used: 'This invite has already been accepted. If it was sent to you, you already have access: signing in with an invited email accepts its invites automatically.',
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
const DEST = { entity: () => '/', project: (id: string) => `/p/${id}`, artifact: (id: string) => `/a/${id}` };

export default async function InvitePage({ params, searchParams }: PageProps<'/invite/[token]'>) {
  const { token } = await params;
  const { error } = await searchParams;
  const user = await optionalUser();
  const message = typeof error === 'string' ? (Object.hasOwn(ERRORS, error) ? ERRORS[error] : ERRORS.failed) : null;

  async function accept() {
    'use server';
    const u = await optionalUser();
    if (!u) redirect(`/invite/${token}`);
    let to: string;
    try {
      const r = await acceptInvite(await getCtx(), u.userId, token);
      to = DEST[r.scope](r.targetId);
    } catch (e) {
      if (e instanceof DomainError) redirect(`/invite/${token}?error=${codeFor(e)}`);
      throw e;
    }
    redirect(to);
  }

  const idps = user ? [] : await listIdps(await getCtx(), { enabledOnly: true });
  const returnTo = encodeURIComponent(`/invite/${token}`);
  return (
    <main className="auth">
      <div className="card">
        <div className="card-body">
          <div>
            <h1>You’ve been invited</h1>
            <p className="lead">
              {user ? <>Accept to get access as <strong>{user.email}</strong>.</> : 'Sign in with the account this invite was sent to.'}
            </p>
          </div>
          {message && <p className="alert alert-error" role="alert">{message}</p>}
          {error === 'used' && user && <Link className="btn btn-block" href="/">Go to Home</Link>}
          {user ? (
            <form action={accept}><button className="btn btn-primary btn-block" type="submit">Accept invite</button></form>
          ) : (
            <div className="providers">
              {idps.map((i) => <a key={i.id} className="btn btn-block" href={`/auth/login/${i.id}?returnTo=${returnTo}`}>Continue with {i.name}</a>)}
              {!idps.length && <p className="alert alert-error">No sign-in provider is configured yet.</p>}
            </div>
          )}
          {user && <form action="/auth/logout" method="post"><button className="btn btn-sm btn-ghost btn-block" type="submit">Not you? Sign out</button></form>}
        </div>
      </div>
    </main>
  );
}
