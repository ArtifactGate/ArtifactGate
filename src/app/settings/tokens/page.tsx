import type { Metadata } from 'next';
import { listApiTokens } from '@/auth/tokens';
import { listEntities } from '@/domain/entities';
import { getCtx } from '@/runtime';
import { createTokenForm, revokeTokenForm } from '@/web/actions';
import { currentActor, fmtDate, isPast, requireUser } from '@/web/session';
import { ActionForm } from '@/web/ui';
import { AccountSettingsHeader } from '@/web/tabs';

export const metadata: Metadata = { title: 'Account settings · API tokens' };

export default async function TokensPage() {
  const user = await requireUser('/settings/tokens');
  const ctx = await getCtx();
  const actor = currentActor(user);
  const [tokens, entities] = await Promise.all([listApiTokens(ctx, actor), listEntities(ctx, actor)]);

  return (
    <main className="page">
      <AccountSettingsHeader active="tokens" user={user} />
      <p className="sub">Personal tokens let your coding agents publish and read artifacts over MCP at <code>{ctx.config.appUrl}/mcp</code>.</p>

      <section className="card" aria-labelledby="new">
        <div className="card-head"><h2 id="new">New token</h2></div>
        <div className="card-body">
          <ActionForm action={createTokenForm}>
            <div className="row">
              <label className="field">Name<input type="text" name="name" required placeholder="e.g. laptop – Claude Code" /></label>
              <label className="field narrow">Access
                <select name="scope" defaultValue="write"><option value="write">read + write</option><option value="read">read only</option></select>
              </label>
              <label className="field">Limit to entity
                <select name="entityId" defaultValue="">
                  <option value="">All my entities</option>
                  {entities.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                </select>
              </label>
              <button className="btn btn-primary" type="submit">Create token</button>
            </div>
          </ActionForm>
        </div>
      </section>

      <section className="card" aria-labelledby="list">
        <div className="card-head"><h2 id="list">Your tokens</h2></div>
        {tokens.length ? (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Name</th><th>Access</th><th>Limited to</th><th>Last used</th><th>Created</th><th aria-label="Actions" /></tr></thead>
              <tbody>
                {tokens.map((t) => (
                  <tr key={t.id}>
                    <td>{t.name}</td>
                    <td><span className="badge">{t.scope}</span></td>
                    <td className="meta">{t.projectName ? `project ${t.projectName}` : t.entitySlug ? `entity ${t.entitySlug}` : 'everything'}</td>
                    <td className="meta">{t.lastUsedAt ? fmtDate(t.lastUsedAt) : 'never'}</td>
                    <td className="meta">{fmtDate(t.createdAt)}</td>
                    <td className="actions">
                      {t.revokedAt ? <span className="badge badge-danger">revoked</span>
                        : isPast(t.expiresAt) ? <span className="badge">expired</span>
                          : (
                            <ActionForm action={revokeTokenForm} className="inline-form" confirm={`Revoke “${t.name}”? Agents using it stop working immediately.`}>
                              <input type="hidden" name="tokenId" value={t.id} />
                              <button className="btn btn-sm btn-danger" type="submit">Revoke</button>
                            </ActionForm>
                          )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="empty">No tokens yet.</p>}
      </section>
    </main>
  );
}
