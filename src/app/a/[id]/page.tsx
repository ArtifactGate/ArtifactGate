import Link from 'next/link';
import { roleAtLeast } from '@/domain/access';
import { loadViewer } from '@/content/viewer';
import { getCtx } from '@/runtime';
import { CopyButton, VersionSelect } from '@/web/ui';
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
          {roleAtLeast(v.role, 'owner') && !artifact.project_id && <Link className="btn btn-sm" href={`/share/artifact/${artifact.id}`}>Share</Link>}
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
