import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { listIdps } from '@/auth/idps';
import { getCtx } from '@/runtime';
import { addIdpForm, updateIdpForm } from '@/web/actions';
import { requireUser } from '@/web/session';
import { ActionForm, CopyButton } from '@/web/ui';
import Link from 'next/link';

export const metadata: Metadata = { title: 'Sign-in providers' };

export default async function IdpsPage() {
  const user = await requireUser('/admin/idps');
  if (!user.isInstanceAdmin) notFound();
  const ctx = await getCtx();
  const idps = await listIdps(ctx, { enabledOnly: false });
  const callback = `${ctx.config.appUrl}/auth/callback`;

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <div className="crumbs"><Link href="/admin">Admin</Link> / sign-in providers</div>
          <h1>Sign-in providers</h1>
          <p className="sub">OpenID Connect providers people can sign in with. Client secrets are write-only.</p>
        </div>
      </div>

      <section className="card" aria-labelledby="callback">
        <div className="card-head"><h2 id="callback">Redirect URI</h2><p>Paste this into the provider’s client configuration.</p></div>
        <div className="card-body"><div className="secret"><code>{callback}</code><CopyButton text={callback} /></div></div>
      </section>

      {idps.map((i) => (
        <section className="card" key={i.id} aria-label={i.name}>
          <div className="card-head">
            <div>
              <h2>{i.name} <span className={i.enabled ? 'badge badge-ok' : 'badge'}>{i.enabled ? 'enabled' : 'disabled'}</span></h2>
              <p>{i.kind === 'google' ? 'Google' : 'OIDC'} · <code>{i.issuer}</code></p>
            </div>
            <ActionForm action={updateIdpForm} className="inline-form">
              <input type="hidden" name="id" value={i.id} />
              <input type="hidden" name="enabled" value={i.enabled ? '0' : '1'} />
              <button className={i.enabled ? 'btn btn-sm btn-danger' : 'btn btn-sm'} type="submit">{i.enabled ? 'Disable' : 'Enable'}</button>
            </ActionForm>
          </div>
          <div className="card-body">
            <ActionForm action={updateIdpForm}>
              <input type="hidden" name="id" value={i.id} />
              <div className="row">
                <label className="field">Display name<input type="text" name="name" required defaultValue={i.name} /></label>
                <label className="field">Client ID<input type="text" name="clientId" required defaultValue={i.clientId} /></label>
                <label className="field">Client secret<input type="password" name="clientSecret" autoComplete="off" placeholder="unchanged" /></label>
                <button className="btn" type="submit">Save</button>
              </div>
            </ActionForm>
          </div>
        </section>
      ))}

      <section className="card" aria-labelledby="add">
        <div className="card-head"><h2 id="add">Add a provider</h2></div>
        <div className="card-body">
          <ActionForm action={addIdpForm}>
            <div className="row">
              <label className="field narrow">Type
                <select name="kind" defaultValue="oidc"><option value="oidc">OIDC</option><option value="google">Google</option></select>
              </label>
              <label className="field">Display name<input type="text" name="name" required placeholder="Company SSO" /></label>
            </div>
            <label className="field">Issuer URL<input type="url" name="issuer" placeholder="https://auth.example.com/application/o/artifactgate/" />
              <span className="hint">Ignored for Google (uses https://accounts.google.com).</span>
            </label>
            <div className="row">
              <label className="field">Client ID<input type="text" name="clientId" required /></label>
              <label className="field">Client secret<input type="password" name="clientSecret" autoComplete="off" placeholder="empty for a public client" /></label>
            </div>
            <div><button className="btn btn-primary" type="submit">Add provider</button></div>
          </ActionForm>
        </div>
      </section>
    </main>
  );
}
