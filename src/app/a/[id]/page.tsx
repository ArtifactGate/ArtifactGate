import Link from 'next/link';
import { roleAtLeast } from '@/domain/access';
import { loadViewer } from '@/content/viewer';
import { getCtx } from '@/runtime';
import { listProjects } from '@/domain/projects';
import { deleteArtifactForm, moveArtifactForm } from '@/web/actions';
import { ActionForm, CopyButton, VersionSelect } from '@/web/ui';
import { currentActor, fmtDate, orNotFound, requireUser } from '@/web/session';

export default async function ArtifactPage({ params, searchParams }: PageProps<'/a/[id]'>) {
  const { id } = await params;
  const sp = await searchParams;
  const requested = typeof sp.v === 'string' && /^\d+$/.test(sp.v) ? Number(sp.v) : undefined;
  const user = await requireUser(`/a/${id}${requested ? `?v=${requested}` : ''}`);
  const ctx = await getCtx();
  const v = await orNotFound(loadViewer(ctx, currentActor(user), { artifactId: id, version: requested }));
  const { artifact, version, breadcrumb } = v;
  const link = `${ctx.config.appUrl}/a/${artifact.id}${requested ? `?v=${version.number}` : ''}`;
  const prev = v.versions.find((x) => x.number < version.number);
  const isOwner = roleAtLeast(v.role, 'owner');
  const projects = isOwner ? await listProjects(ctx, currentActor(user), artifact.entity_id) : [];
  const back = breadcrumb.project ? `/p/${breadcrumb.project.id}` : `/e/${breadcrumb.entity.slug}`;

  return (
    <main className="viewer">
      <div className="viewer-bar">
        <div className="viewer-title">
          <div className="crumbs">
            <Link href="/">Home</Link> / <Link href={`/e/${breadcrumb.entity.slug}`}>{breadcrumb.entity.slug}</Link>
            {breadcrumb.project && <> / <Link href={`/p/${breadcrumb.project.id}`}>{breadcrumb.project.slug}</Link></>}
          </div>
          <h1>{artifact.title} <span className="badge">{artifact.kind}</span></h1>
          <p className="sub">
            v{version.number} · {fmtDate(version.created_at)}{version.message ? ` · ${version.message}` : ''}
          </p>
        </div>
        <div className="viewer-actions">
          <VersionSelect
            base={`/a/${artifact.id}`}
            current={version.number}
            versions={v.versions.map((x) => ({ number: x.number, label: `v${x.number} · ${fmtDate(x.created_at)} · ${x.author}` }))}
          />
          {prev && <Link className="btn btn-sm" href={`/a/${artifact.id}/diff?from=${prev.number}&to=${version.number}`}>Diff</Link>}
          <CopyButton text={link} />
          <a className="btn btn-sm" href={v.frameSrc} target="_blank" rel="noopener noreferrer">Open</a>
          {isOwner && !artifact.project_id && <Link className="btn btn-sm" href={`/share/artifact/${artifact.id}`}>Share</Link>}
          {isOwner && (
            <details className="manage">
              <summary className="btn btn-sm">Manage</summary>
              <div className="manage-panel">
                <ActionForm action={moveArtifactForm} className="form">
                  <input type="hidden" name="artifactId" value={artifact.id} />
                  <label className="field">Move to
                    <select name="toProjectId" defaultValue={artifact.project_id ?? ''}>
                      <option value="">No project (entity-level, own sharing)</option>
                      {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  </label>
                  <p className="fine">Moving into a project replaces this artifact&apos;s own sharing with the project&apos;s.</p>
                  <button className="btn btn-sm" type="submit">Move</button>
                </ActionForm>
                <ActionForm action={deleteArtifactForm} className="form" confirm={`Delete “${artifact.title}”? It can be restored for 30 days.`}>
                  <input type="hidden" name="artifactId" value={artifact.id} />
                  <input type="hidden" name="returnTo" value={back} />
                  <button className="btn btn-sm btn-danger" type="submit">Delete</button>
                </ActionForm>
              </div>
            </details>
          )}
        </div>
      </div>
      <iframe
        className="viewer-frame"
        title={artifact.title}
        src={v.frameSrc}
        sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
      />
    </main>
  );
}
