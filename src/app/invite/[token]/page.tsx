import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getSessionUser, SESSION_COOKIE } from '@/auth/sessions';
import { listIdps } from '@/auth/idps';
import { DomainError } from '@/domain/errors';
import { acceptInvite } from '@/domain/invites';
import { getCtx } from '@/runtime';

export default async function InvitePage({ params, searchParams }: PageProps<'/invite/[token]'>) {
  const { token } = await params;
  const ctx = await getCtx();
  const user = await getSessionUser(ctx, (await cookies()).get(SESSION_COOKIE)?.value);

  if (!user) {
    const idps = await listIdps(ctx, { enabledOnly: true });
    const returnTo = encodeURIComponent(`/invite/${token}`);
    return (
      <main>
        <h1>Sign in to accept</h1>
        <ul>
          {idps.map((i) => <li key={i.id}><a href={`/auth/login/${i.id}?returnTo=${returnTo}`}>Sign in with {i.name}</a></li>)}
        </ul>
      </main>
    );
  }

  async function accept() {
    'use server';
    const c = await getCtx();
    const u = await getSessionUser(c, (await cookies()).get(SESSION_COOKIE)?.value);
    if (!u) redirect(`/invite/${token}`);
    try {
      await acceptInvite(c, u.userId, token);
    } catch (e) {
      if (e instanceof DomainError) redirect(`/invite/${token}?error=${encodeURIComponent(e.message)}`);
      throw e;
    }
    redirect('/');
  }

  const { error } = await searchParams;
  return (
    <main>
      <h1>You have been invited</h1>
      <p>Signed in as {user.email}.</p>
      {typeof error === 'string' && <p role="alert">{error}</p>}
      <form action={accept}><button type="submit">Accept invite</button></form>
    </main>
  );
}
