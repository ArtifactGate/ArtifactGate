import type { Metadata } from 'next';
import { artifactPath, projectPath } from '@/domain/locate';
import Link from 'next/link';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { listLibrary, type LibraryArtifact, type LibraryProject } from '@/domain/library';
import { tagsFor } from '@/domain/tags';
import { KindIcon } from '@/web/kind-icon';
import { TagList } from '@/web/tags';
import { getCtx } from '@/runtime';
import { Badge } from '@/components/ui/badge';
import { Empty, LinkTabs, Page, PageHeader, Section, roleBadge } from '@/web/page';
import { currentActor, fmtDate, requireUser } from '@/web/session';

export const metadata: Metadata = { title: 'Library' };

export default async function LibraryPage({ searchParams }: PageProps<'/library'>) {
  const tab = (await searchParams).tab === 'shared' ? 'shared' : 'created';
  const user = await requireUser(`/library${tab === 'shared' ? '?tab=shared' : ''}`);
  const lib = await listLibrary(await getCtx(), currentActor(user));
  const view = lib[tab];
  const tags = await tagsFor(await getCtx(), [
    ...view.projects.map((p) => ({ type: 'project' as const, id: p.id })),
    ...view.artifacts.map((a) => ({ type: 'artifact' as const, id: a.id })),
  ]);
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
        {view.projects.length ? <ProjectTable rows={view.projects} tags={tags} /> : (
          <Empty>{tab === 'created' ? 'You haven’t created any projects yet.' : 'No projects have been shared with you.'}</Empty>
        )}
      </Section>

      <Section title="Artifacts" flush>
        {view.artifacts.length ? <ArtifactTable rows={view.artifacts} tags={tags} showProject={tab === 'created'} /> : (
          <Empty>{tab === 'created' ? 'Nothing published yet. Agents publish over MCP; create a token under Account settings.' : 'No individual artifacts have been shared with you.'}</Empty>
        )}
      </Section>
    </Page>
  );
}

function ProjectTable({ rows, tags }: { rows: LibraryProject[]; tags: Map<string, string[]> }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Project</TableHead>
          <TableHead className="w-56">Location</TableHead>
          <TableHead className="w-32">Your role</TableHead>
          <TableHead className="w-36 text-right">Created</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((p) => (
          <TableRow key={p.id}>
            <TableCell>
              <div className="grid min-w-0 gap-1"><span className="flex min-w-0 items-center gap-2"><KindIcon kind="project" /><Link className="truncate font-medium hover:underline" href={projectPath(p.entitySlug, p.slug)}>{p.name}</Link>{p.archived && <Badge variant="outline">archived</Badge>}</span><TagList tags={tags.get(`project:${p.id}`) ?? []} /></div>
            </TableCell>
            <TableCell><Link className="block truncate text-muted-foreground hover:text-foreground" href={`/e/${p.entitySlug}`}>{p.entityName}</Link></TableCell>
            <TableCell>{roleBadge(p.role)}</TableCell>
            <TableCell className="whitespace-nowrap text-right tabular-nums text-muted-foreground" data-label="Created">{fmtDate(p.createdAt)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function ArtifactTable({ rows, tags, showProject }: { rows: LibraryArtifact[]; tags: Map<string, string[]>; showProject: boolean }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Artifact</TableHead>
          <TableHead className="w-56">Location</TableHead>
          <TableHead className="w-32">Your role</TableHead>
          <TableHead className="w-36 text-right">Updated</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((a) => (
          <TableRow key={a.id}>
            <TableCell>
              <div className="grid min-w-0 gap-1"><span className="flex min-w-0 items-center gap-2"><KindIcon kind={a.kind} /><Link className="truncate font-medium hover:underline" href={artifactPath(a.entitySlug, a.slug)}>{a.title}</Link></span><TagList tags={tags.get(`artifact:${a.id}`) ?? []} /></div>
            </TableCell>
            <TableCell className="text-muted-foreground">
              <div className="truncate">
                <Link className="hover:text-foreground" href={`/e/${a.entitySlug}`}>{a.entityName}</Link>
                {showProject && a.projectId && <><span> / </span><Link className="hover:text-foreground" href={projectPath(a.entitySlug, a.projectSlug!)}>{a.projectName}</Link></>}
              </div>
            </TableCell>
            <TableCell>{roleBadge(a.role)}</TableCell>
            <TableCell className="whitespace-nowrap text-right tabular-nums text-muted-foreground" data-label="Updated">{fmtDate(a.updatedAt)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
