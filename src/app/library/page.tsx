import type { Metadata } from 'next';
import Link from 'next/link';
import { listLibrary, type LibraryArtifact, type LibraryProject } from '@/domain/library';
import { getCtx } from '@/runtime';
import { currentActor, fmtDate, requireUser } from '@/web/session';
import { Tabs } from '@/web/tabs';

export const metadata: Metadata = { title: 'Library' };

export default async function LibraryPage({ searchParams }: PageProps<'/library'>) {
  const tab = (await searchParams).tab === 'shared' ? 'shared' : 'created';
  const user = await requireUser(`/library${tab === 'shared' ? '?tab=shared' : ''}`);
  const lib = await listLibrary(await getCtx(), currentActor(user));
  const view = lib[tab];
  const count = (k: 'created' | 'shared') => lib[k].projects.length + lib[k].artifacts.length;

  return (
    <main className="page">
      <div className="page-head page-head-tabs">
        <div>
          <h1>Library</h1>
          <p className="sub">{tab === 'created' ? 'Projects you created and artifacts you published, across all entities.' : 'Projects and artifacts other people shared with you.'}</p>
        </div>
        <Tabs
          label="Library"
          active={tab}
          items={[
            { key: 'created', href: '/library', label: 'Created by me', count: count('created') },
            { key: 'shared', href: '/library?tab=shared', label: 'Shared with me', count: count('shared') },
          ]}
        />
      </div>

      <section className="card" aria-labelledby="lib-projects">
        <div className="card-head"><h2 id="lib-projects">Projects</h2></div>
        {view.projects.length ? <ProjectTable rows={view.projects} /> : (
          <p className="empty">{tab === 'created' ? 'You haven’t created any projects yet.' : 'No projects have been shared with you.'}</p>
        )}
      </section>

      <section className="card" aria-labelledby="lib-artifacts">
        <div className="card-head"><h2 id="lib-artifacts">Artifacts</h2></div>
        {view.artifacts.length ? <ArtifactTable rows={view.artifacts} showProject={tab === 'created'} /> : (
          <p className="empty">{tab === 'created' ? 'Nothing published yet. Agents publish over MCP — see Account → API tokens.' : 'No individual artifacts have been shared with you.'}</p>
        )}
      </section>
    </main>
  );
}

function ProjectTable({ rows }: { rows: LibraryProject[] }) {
  return (
    <div className="table-wrap">
      <table>
        <thead><tr><th>Project</th><th>Entity</th><th>Your role</th><th>Created</th></tr></thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.id}>
              <td><Link className="title" href={`/p/${p.id}`}>{p.name}</Link></td>
              <td><Link href={`/e/${p.entitySlug}`}>{p.entityName}</Link></td>
              <td><span className="badge">{p.role}</span></td>
              <td className="meta">{fmtDate(p.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ArtifactTable({ rows, showProject }: { rows: LibraryArtifact[]; showProject: boolean }) {
  return (
    <div className="table-wrap">
      <table>
        <thead><tr><th>Title</th><th>Kind</th><th>Entity</th>{showProject && <th>Project</th>}<th>Your role</th><th>Updated</th></tr></thead>
        <tbody>
          {rows.map((a) => (
            <tr key={a.id}>
              <td><Link className="title" href={`/a/${a.id}`}>{a.title}</Link></td>
              <td><span className="badge">{a.kind}</span></td>
              <td><Link href={`/e/${a.entitySlug}`}>{a.entityName}</Link></td>
              {showProject && <td>{a.projectId ? <Link href={`/p/${a.projectId}`}>{a.projectName}</Link> : <span className="meta">—</span>}</td>}
              <td><span className="badge">{a.role}</span></td>
              <td className="meta">{fmtDate(a.updatedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
