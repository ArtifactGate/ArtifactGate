import Link from 'next/link';
import { UsersIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { roleAtLeast } from '@/domain/access';
import { countVersions, listArtifacts } from '@/domain/artifacts';
import { getProject } from '@/domain/projects';
import { tagEditorData, tagsFor } from '@/domain/tags';
import { setTagsForm } from '@/web/actions';
import { TagEditor, TagList } from '@/web/tags';
import { getCtx } from '@/runtime';
import { Empty, Page, PageHeader, Section, roleBadge } from '@/web/page';
import { currentActor, fmtDate, orNotFound, requireUser } from '@/web/session';

export default async function ProjectPage({ params }: PageProps<'/p/[projectId]'>) {
  const { projectId } = await params;
  const user = await requireUser(`/p/${projectId}`);
  const ctx = await getCtx();
  const actor = currentActor(user);
  const p = await orNotFound(getProject(ctx, actor, projectId));
  const artifacts = await listArtifacts(ctx, actor, { projectId: p.id });
  const versions = await countVersions(ctx, artifacts.map((a) => a.id));
  const tags = await tagsFor(ctx, [{ type: 'project', id: p.id }, ...artifacts.map((a) => ({ type: 'artifact' as const, id: a.id }))]);
  const editor = roleAtLeast(p.role, 'editor') ? await tagEditorData(ctx, actor, p.entity_id) : null;

  return (
    <Page>
      <PageHeader
        crumbs={[{ href: '/', label: 'Home' }, { href: `/e/${p.entity_slug}`, label: p.entity_slug }, { label: p.slug }]}
        title={p.name}
        description={(
          <span className="flex flex-wrap items-center gap-2">Your role {roleBadge(p.role)}<TagList tags={tags.get(`project:${p.id}`) ?? []} /></span>
        )}
        actions={(
          <>
            {editor && <TagEditor type="project" id={p.id} current={tags.get(`project:${p.id}`) ?? []} {...editor} action={setTagsForm} />}
            <Button variant="outline" asChild><Link href={`/share/project/${p.id}`}><UsersIcon />{roleAtLeast(p.role, 'owner') ? 'Share' : 'People'}</Link></Button>
          </>
        )}
      />

      <Section title="Artifacts" flush>
        {artifacts.length ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-(--card-spacing)">Title</TableHead>
                <TableHead>Kind</TableHead>
                <TableHead>Updated</TableHead>
                <TableHead className="pr-(--card-spacing) text-right">Versions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {artifacts.map((a) => (
                <TableRow key={a.id}>
                  <TableCell className="pl-(--card-spacing)">
                    <div className="grid gap-1">
                      <Link className="font-medium hover:underline" href={`/a/${a.id}`}>{a.title}</Link>
                      <TagList tags={tags.get(`artifact:${a.id}`) ?? []} />
                    </div>
                  </TableCell>
                  <TableCell><Badge variant="outline">{a.kind}</Badge></TableCell>
                  <TableCell className="text-muted-foreground">{fmtDate(a.updated_at)}</TableCell>
                  <TableCell className="pr-(--card-spacing) text-right tabular-nums text-muted-foreground">{versions.get(a.id) ?? 0}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : <Empty>No artifacts yet. Agents publish into this project over MCP.</Empty>}
      </Section>
    </Page>
  );
}
