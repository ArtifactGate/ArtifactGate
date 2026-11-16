import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getArtifact } from '@/domain/artifacts';
import { Forbidden } from '@/domain/errors';
import { listInvites } from '@/domain/invites';
import { getProject } from '@/domain/projects';
import { listShareMembers } from '@/domain/sharing';
import { getCtx } from '@/runtime';
import { removeShareForm, revokeInviteForm, shareForm } from '@/web/actions';
import { currentActor, fmtDate, orNotFound, requireUser } from '@/web/session';
import { ActionForm } from '@/web/ui';
import Link from 'next/link';

export const metadata: Metadata = { title: 'Sharing' };

const ROLES = ['viewer', 'commenter', 'editor', 'owner'] as const;

export default async function SharePage({ params }: PageProps<'/share/[type]/[id]'>) {
  const { type, id } = await params;
  if (type !== 'project' && type !== 'artifact') notFound();
  const user = await requireUser(`/share/${type}/${id}`);
  const ctx = await getCtx();
  const actor = currentActor(user);
  const target = { type, id } as const;
  const members = await orNotFound(listShareMembers(ctx, actor, target));
  const { title, back } = type === 'project'
    ? await getProject(ctx, actor, id).then((p) => ({ title: p.name, back: `/p/${p.id}` }))
    : await getArtifact(ctx, actor, { artifactId: id }).then(({ artifact: a }) => ({ title: a.title, back: `/a/${a.id}` }));
  // Only owners (and entity/instance admins) may manage; everyone else gets a read-only list.
  const invites = await listInvites(ctx, actor, { scope: type, id }).catch((e) => {
    if (e instanceof Forbidden) return null;
    throw e;
  });
  const canManage = invites !== null;
  const hidden = <><input type="hidden" name="type" value={type} /><input type="hidden" name="id" value={id} /></>;

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <div className="crumbs"><Link href="/">Home</Link> / <Link href={back}>{title}</Link> / sharing</div>
          <h1>Share “{title}”</h1>
          <p className="sub">{type === 'project' ? 'Access applies to every artifact in this project.' : 'Access to this artifact only.'}</p>
        </div>
      </div>

      <section className="card" aria-labelledby="people">
        <div className="card-head"><h2 id="people">People with access</h2></div>
        {members.length ? (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Person</th><th>Role</th>{canManage && <th aria-label="Actions" />}</tr></thead>
              <tbody>
                {members.map((m) => (
                  <tr key={m.userId}>
                    <td>
                      <div>{m.name} {m.external && <span className="badge">external</span>}</div>
                      <div className="meta">{m.email}</div>
                    </td>
                    <td>
                      {canManage ? (
                        <ActionForm action={shareForm} className="inline-form">
                          {hidden}
                          <input type="hidden" name="email" value={m.email} />
                          <select name="role" defaultValue={m.role} aria-label={`Role for ${m.email}`}>
                            {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                          </select>
                          <button className="btn btn-sm" type="submit">Save</button>
                        </ActionForm>
                      ) : <span className="badge">{m.role}</span>}
                    </td>
                    {canManage && (
                      <td className="actions">
                        <ActionForm action={removeShareForm} className="inline-form" confirm={`Remove access for ${m.email}?`}>
                          {hidden}
                          <input type="hidden" name="userId" value={m.userId} />
                          <button className="btn btn-sm btn-danger" type="submit">Remove</button>
                        </ActionForm>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="empty">Only entity admins can see this yet.</p>}
      </section>

      {canManage && (
        <div className="grid-2">
          <section className="card" aria-labelledby="add">
            <div className="card-head"><h2 id="add">Add people</h2></div>
            <div className="card-body">
              <p className="meta">Someone with an account gets access right away; for anyone else you get an invite link to send them.</p>
              <ActionForm action={shareForm}>
                {hidden}
                <div className="row">
                  <label className="field">Email<input type="email" name="email" required placeholder="name@company.com" /></label>
                  <label className="field narrow">Role
                    <select name="role" defaultValue="viewer">{ROLES.map((r) => <option key={r} value={r}>{r}</option>)}</select>
                  </label>
                  <button className="btn btn-primary" type="submit">Share</button>
                </div>
              </ActionForm>
            </div>
          </section>

          <section className="card" aria-labelledby="pending">
            <div className="card-head"><h2 id="pending">Pending invites</h2></div>
            {invites.some((i) => !i.accepted_at) ? (
              <ul className="list">
                {invites.filter((i) => !i.accepted_at).map((i) => (
                  <li key={i.id}>
                    <div className="grow"><div>{i.email}</div><div className="meta">{i.role} · expires {fmtDate(i.expires_at)}</div></div>
                    <ActionForm action={revokeInviteForm} className="inline-form">
                      <input type="hidden" name="inviteId" value={i.id} />
                      <button className="btn btn-sm btn-danger" type="submit">Revoke</button>
                    </ActionForm>
                  </li>
                ))}
              </ul>
            ) : <p className="empty">No pending invites.</p>}
          </section>
        </div>
      )}
    </main>
  );
}
