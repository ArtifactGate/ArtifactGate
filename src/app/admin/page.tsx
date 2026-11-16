import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { listEntities } from '@/domain/entities';
import { listUsers } from '@/domain/users';
import { getCtx } from '@/runtime';
import { createEntityForm, setUserStatusForm } from '@/web/actions';
import { currentActor, requireUser } from '@/web/session';
import { ActionForm } from '@/web/ui';
import Link from 'next/link';

export const metadata: Metadata = { title: 'Admin' };

export default async function AdminPage({ searchParams }: PageProps<'/admin'>) {
  const user = await requireUser('/admin');
  if (!user.isInstanceAdmin) notFound();
  const ctx = await getCtx();
  const actor = currentActor(user);
  const { q } = await searchParams;
  const term = typeof q === 'string' ? q : '';
  const [users, entities] = await Promise.all([listUsers(ctx, actor, { q: term }), listEntities(ctx, actor)]);

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <h1>Instance admin</h1>
          <p className="sub">Users, entities and sign-in providers for this ArtifactGate.</p>
        </div>
        <Link className="btn" href="/admin/idps">Sign-in providers</Link>
      </div>

      <div className="grid-2">
        <section className="card" aria-labelledby="entities">
          <div className="card-head"><h2 id="entities">Entities</h2></div>
          {entities.length ? (
            <ul className="list">
              {entities.map((e) => (
                <li key={e.id}>
                  <div className="grow"><Link className="title" href={`/e/${e.slug}`}>{e.name}</Link><div className="meta">{e.slug}</div></div>
                  <Link className="btn btn-sm" href={`/e/${e.slug}/settings`}>Settings</Link>
                </li>
              ))}
            </ul>
          ) : <p className="empty">No entities yet.</p>}
        </section>

        <section className="card" aria-labelledby="new-entity">
          <div className="card-head"><h2 id="new-entity">New entity</h2><p>An organization or team that owns projects.</p></div>
          <div className="card-body">
            <ActionForm action={createEntityForm}>
              <label className="field">Name<input type="text" name="name" required placeholder="Acme Inc." /></label>
              <label className="field">Slug<input type="text" name="slug" required pattern="[a-z0-9][a-z0-9\-]{0,62}" placeholder="acme" />
                <span className="hint">Lowercase letters, digits and dashes. Used in URLs and by agents.</span>
              </label>
              <label className="field">First admin’s email<input type="email" name="adminEmail" required placeholder="lead@acme.com" /></label>
              <div><button className="btn btn-primary" type="submit">Create entity</button></div>
            </ActionForm>
          </div>
        </section>
      </div>

      <section className="card" aria-labelledby="users">
        <div className="card-head">
          <h2 id="users">Users</h2>
          <form method="get" className="inline-form" role="search">
            <input type="search" name="q" defaultValue={term} placeholder="Search name or email" aria-label="Search users" />
            <button className="btn btn-sm" type="submit">Search</button>
          </form>
        </div>
        {users.length ? (
          <div className="table-wrap">
            <table>
              <thead><tr><th>User</th><th>Status</th><th aria-label="Actions" /></tr></thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id}>
                    <td>
                      <div>{u.name} {u.isInstanceAdmin && <span className="badge badge-accent">instance admin</span>}</div>
                      <div className="meta">{u.email}</div>
                    </td>
                    <td><span className={u.status === 'active' ? 'badge badge-ok' : 'badge badge-danger'}>{u.status}</span></td>
                    <td className="actions">
                      {u.id !== user.userId && (
                        <ActionForm action={setUserStatusForm} className="inline-form"
                          confirm={u.status === 'active' ? `Deactivate ${u.email}? They are signed out everywhere and their tokens stop working.` : undefined}>
                          <input type="hidden" name="userId" value={u.id} />
                          <input type="hidden" name="status" value={u.status === 'active' ? 'deactivated' : 'active'} />
                          <button className={u.status === 'active' ? 'btn btn-sm btn-danger' : 'btn btn-sm'} type="submit">
                            {u.status === 'active' ? 'Deactivate' : 'Reactivate'}
                          </button>
                        </ActionForm>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="empty">No users match.</p>}
      </section>
    </main>
  );
}
