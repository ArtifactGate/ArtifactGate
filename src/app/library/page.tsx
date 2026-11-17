import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { listLibrary, type LibraryArtifact, type LibraryProject } from '@/domain/library';
import { getCtx } from '@/runtime';
import { Empty, LinkTabs, Page, PageHeader, Section, roleBadge } from '@/web/page';
import { currentActor, fmtDate, requireUser } from '@/web/session';

export const metadata: Metadata = { title: 'Library' };

export default async function LibraryPage({ searchParams }: PageProps<'/library'>) {
  const tab = (await searchParams).tab === 'shared' ? 'shared' : 'created';
  const user = await requireUser(`/library${tab === 'shared' ? '?tab=shared' : ''}`);
  const lib = await listLibrary(await getCtx(), currentActor(user));
  const view = lib[tab];
  const count = (k: 'created' | 'shared') => lib[k].projects.length + lib[k].artifacts.length;

  return (
    <Page>
      <PageHeader
        title="Library"
        description={tab === 'created' ? 'Projects you created and artifacts you published, across all entities.' : 'Projects and artifacts other people shared with you.'}
      >
        <LinkTabs
          label="Library"
          active={tab}
          items={[
            { key: 'created', href: '/library', label: 'Created by me', count: count('created') },
            { key: 'shared', href: '/library?tab=shared', label: 'Shared with me', count: count('shared') },
          ]}
        />
      </PageHeader>

      <Section title="Projects" flush>
        {view.projects.length ? <ProjectTable rows={view.projects} /> : (
          <Empty>{tab === 'created' ? 'You haven’t created any projects yet.' : 'No projects have been shared with you.'}</Empty>
        )}
      </Section>

      <Section title="Artifacts" flush>
        {view.artifacts.length ? <ArtifactTable rows={view.artifacts} showProject={tab === 'created'} /> : (
          <Empty>{tab === 'created' ? 'Nothing published yet. Agents publish over MCP; create a token under Account settings.' : 'No individual artifacts have been shared with you.'}</Empty>
        )}
      </Section>
    </Page>
  );
}

function ProjectTable({ rows }: { rows: LibraryProject[] }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="pl-(--card-spacing)">Project</TableHead>
          <TableHead>Entity</TableHead>
          <TableHead>Your role</TableHead>
          <TableHead className="pr-(--card-spacing)">Created</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((p) => (
          <TableRow key={p.id}>
            <TableCell className="pl-(--card-spacing)"><Link className="font-medium hover:underline" href={`/p/${p.id}`}>{p.name}</Link></TableCell>
            <TableCell><Link className="text-muted-foreground hover:text-foreground" href={`/e/${p.entitySlug}`}>{p.entityName}</Link></TableCell>
            <TableCell>{roleBadge(p.role)}</TableCell>
            <TableCell className="pr-(--card-spacing) text-muted-foreground">{fmtDate(p.createdAt)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function ArtifactTable({ rows, showProject }: { rows: LibraryArtifact[]; showProject: boolean }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="pl-(--card-spacing)">Title</TableHead>
          <TableHead>Kind</TableHead>
          <TableHead>Entity</TableHead>
          {showProject && <TableHead>Project</TableHead>}
          <TableHead>Your role</TableHead>
          <TableHead className="pr-(--card-spacing)">Updated</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((a) => (
          <TableRow key={a.id}>
            <TableCell className="pl-(--card-spacing)"><Link className="font-medium hover:underline" href={`/a/${a.id}`}>{a.title}</Link></TableCell>
            <TableCell><Badge variant="outline">{a.kind}</Badge></TableCell>
            <TableCell><Link className="text-muted-foreground hover:text-foreground" href={`/e/${a.entitySlug}`}>{a.entityName}</Link></TableCell>
            {showProject && (
              <TableCell>
                {a.projectId ? <Link className="text-muted-foreground hover:text-foreground" href={`/p/${a.projectId}`}>{a.projectName}</Link> : <span className="text-muted-foreground">-</span>}
              </TableCell>
            )}
            <TableCell>{roleBadge(a.role)}</TableCell>
            <TableCell className="pr-(--card-spacing) text-muted-foreground">{fmtDate(a.updatedAt)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
