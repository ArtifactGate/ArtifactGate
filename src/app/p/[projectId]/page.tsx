import { countVersions, listArtifacts } from '@/domain/artifacts';
import { roleAtLeast } from '@/domain/access';
import { getProject } from '@/domain/projects';
import { getCtx } from '@/runtime';
import { currentActor, fmtDate, orNotFound, requireUser } from '@/web/session';
import Link from 'next/link';

export default async function ProjectPage({ params }: PageProps<'/p/[projectId]'>) {
  const { projectId } = await params;
  const user = await requireUser(`/p/${projectId}`);
  const ctx = await getCtx();
  const actor = currentActor(user);
  const p = await orNotFound(getProject(ctx, actor, projectId));
  const artifacts = await listArtifacts(ctx, actor, { projectId: p.id });
  const versions = await countVersions(ctx, artifacts.map((a) => a.id));

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <div className="crumbs"><Link href="/">Home</Link> / <Link href={`/e/${p.entity_slug}`}>{p.entity_slug}</Link> / {p.slug}</div>
          <h1>{p.name}</h1>
          <p className="sub">Your role: {p.role}</p>
        </div>
        <Link className="btn" href={`/share/project/${p.id}`}>{roleAtLeast(p.role, 'owner') ? 'Share' : 'People'}</Link>
      </div>

      <section className="card" aria-labelledby="artifacts">
        <div className="card-head"><h2 id="artifacts">Artifacts</h2></div>
        {artifacts.length ? (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Title</th><th>Kind</th><th>Updated</th><th>Versions</th></tr></thead>
              <tbody>
                {artifacts.map((a) => (
                  <tr key={a.id}>
                    <td><Link className="title" href={`/a/${a.id}`}>{a.title}</Link></td>
                    <td><span className="badge">{a.kind}</span></td>
                    <td className="meta">{fmtDate(a.updated_at)}</td>
                    <td className="meta">{versions.get(a.id) ?? 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="empty">No artifacts yet. Agents publish into this project over MCP.</p>}
      </section>
    </main>
  );
}
