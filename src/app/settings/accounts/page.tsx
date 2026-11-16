import type { Metadata } from 'next';
import { listIdentities, listIdps } from '@/auth/idps';
import { getCtx } from '@/runtime';
import { signOutEverywhere } from '@/web/actions';
import { fmtDate, loginErrorMessage, requireUser } from '@/web/session';

export const metadata: Metadata = { title: 'Accounts' };

export default async function AccountsPage({ searchParams }: PageProps<'/settings/accounts'>) {
  const user = await requireUser('/settings/accounts');
  const ctx = await getCtx();
  const [identities, idps] = await Promise.all([listIdentities(ctx, user.userId), listIdps(ctx, { enabledOnly: true })]);
  const error = loginErrorMessage((await searchParams).error);

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <h1>Accounts</h1>
          <p className="sub">Signed in as {user.name} ({user.email}).</p>
        </div>
      </div>
      {error && <p className="alert alert-error" role="alert">{error}</p>}

      <section className="card" aria-labelledby="linked">
        <div className="card-head"><h2 id="linked">Linked sign-in providers</h2><p>Any of these signs you in to this same account.</p></div>
        {identities.length ? (
          <ul className="list">
            {identities.map((i) => (
              <li key={i.id}>
                <div className="grow"><div className="title">{i.providerName}</div><div className="meta">{i.email || i.issuer}</div></div>
                <span className="meta">linked {fmtDate(i.createdAt)}</span>
              </li>
            ))}
          </ul>
        ) : <p className="empty">No providers linked.</p>}
        {idps.length > 0 && (
          <div className="card-foot row">
            {idps.map((i) => (
              <form key={i.id} action={`/auth/link/${i.id}`} method="post">
                <button className="btn" type="submit">Link {i.name}</button>
              </form>
            ))}
          </div>
        )}
      </section>

      <section className="card" aria-labelledby="sessions">
        <div className="card-head"><h2 id="sessions">Sessions</h2></div>
        <div className="card-body">
          <p className="meta">Signs you out in every browser, including this one. API tokens keep working; revoke them under Tokens.</p>
          <form action={signOutEverywhere}><button className="btn btn-danger" type="submit">Sign out everywhere</button></form>
        </div>
      </section>
    </main>
  );
}
