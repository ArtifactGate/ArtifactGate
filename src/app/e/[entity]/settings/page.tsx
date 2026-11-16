import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { listEntityMembers, resolveEntity } from '@/domain/entities';
import { listInvites } from '@/domain/invites';
import { getCtx } from '@/runtime';
import { inviteMemberForm, removeMemberForm, revokeInviteForm, setMemberRoleForm, updateEntityForm } from '@/web/actions';
import { currentActor, fmtDate, orNotFound, requireUser } from '@/web/session';
import { ActionForm } from '@/web/ui';
import Link from 'next/link';

export const metadata: Metadata = { title: 'Entity settings' };

export default async function EntitySettingsPage({ params }: PageProps<'/e/[entity]/settings'>) {
  const { entity: slug } = await params;
  const user = await requireUser(`/e/${slug}/settings`);
  const ctx = await getCtx();
  const actor = currentActor(user);
  const e = await orNotFound(resolveEntity(ctx, actor, slug));
  if (e.role !== 'admin') notFound();
  const members = await listEntityMembers(ctx, actor, e.id);
  const invites = (await listInvites(ctx, actor, { scope: 'entity', id: e.id })).filter((i) => !i.accepted_at);

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <div className="crumbs"><Link href="/">Home</Link> / <Link href={`/e/${e.slug}`}>{e.slug}</Link> / settings</div>
          <h1>{e.name} settings</h1>
        </div>
      </div>

      <section className="card" aria-labelledby="members">
        <div className="card-head"><h2 id="members">Members</h2><p>Admins manage members and see every project.</p></div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Member</th><th>Role</th><th aria-label="Actions" /></tr></thead>
            <tbody>
              {members.map((m) => (
                <tr key={m.userId}>
                  <td><div>{m.name}</div><div className="meta">{m.email}</div></td>
                  <td>
                    <ActionForm action={setMemberRoleForm} className="inline-form">
                      <input type="hidden" name="entityId" value={e.id} />
                      <input type="hidden" name="userId" value={m.userId} />
                      <select name="role" defaultValue={m.role} aria-label={`Role for ${m.email}`}>
                        <option value="member">member</option>
                        <option value="admin">admin</option>
                      </select>
                      <button className="btn btn-sm" type="submit">Save</button>
                    </ActionForm>
                  </td>
                  <td className="actions">
                    <ActionForm action={removeMemberForm} className="inline-form" confirm={`Remove ${m.email} from ${e.name}?`}>
                      <input type="hidden" name="entityId" value={e.id} />
                      <input type="hidden" name="userId" value={m.userId} />
                      <button className="btn btn-sm btn-danger" type="submit">Remove</button>
                    </ActionForm>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="grid-2">
        <section className="card" aria-labelledby="invite">
          <div className="card-head"><h2 id="invite">Add a member</h2></div>
          <div className="card-body">
            <p className="meta">People with an account are added right away; anyone else gets an invite link.</p>
            <ActionForm action={inviteMemberForm}>
              <input type="hidden" name="entityId" value={e.id} />
              <div className="row">
                <label className="field">Email<input type="email" name="email" required placeholder="name@company.com" /></label>
                <label className="field narrow">Role
                  <select name="role" defaultValue="member"><option value="member">member</option><option value="admin">admin</option></select>
                </label>
                <button className="btn btn-primary" type="submit">Add</button>
              </div>
            </ActionForm>
          </div>
          {invites.length > 0 && (
            <ul className="list split">
              {invites.map((i) => (
                <li key={i.id}>
                  <div className="grow"><div>{i.email}</div><div className="meta">Pending · {i.role} · expires {fmtDate(i.expires_at)}</div></div>
                  <ActionForm action={revokeInviteForm} className="inline-form">
                    <input type="hidden" name="inviteId" value={i.id} />
                    <button className="btn btn-sm btn-danger" type="submit">Revoke</button>
                  </ActionForm>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card" aria-labelledby="general">
          <div className="card-head"><h2 id="general">General</h2></div>
          <div className="card-body">
            <ActionForm action={updateEntityForm}>
              <input type="hidden" name="entityId" value={e.id} />
              <label className="field">Name<input type="text" name="name" required defaultValue={e.name} /></label>
              <label className="check">
                <input type="checkbox" name="allowExternalSharing" defaultChecked={e.allowExternalSharing} />
                Allow sharing with people outside this entity
              </label>
              <div><button className="btn btn-primary" type="submit">Save settings</button></div>
            </ActionForm>
          </div>
        </section>
      </div>
    </main>
  );
}
