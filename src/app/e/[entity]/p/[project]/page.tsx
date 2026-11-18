import { projectTitle } from '@/web/titles';
import Link from 'next/link';
import { Share2Icon, UsersIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { roleAtLeast } from '@/domain/access';
import { countVersions, listArtifacts } from '@/domain/artifacts';
import { artifactPath, projectIdBySlug, projectPath } from '@/domain/locate';
import { getProject } from '@/domain/projects';
import { tagEditorData, tagsFor } from '@/domain/tags';
import { setTagsForm } from '@/web/actions';
import { KindIcon } from '@/web/kind-icon';
import { TagEditor, TagList } from '@/web/tags';
import { getCtx } from '@/runtime';
import { Empty, Page, PageHeader, Section, roleBadge } from '@/web/page';
import { currentActor, fmtDate, orNotFound, requireUser } from '@/web/session';

export async function generateMetadata({ params }: PageProps<'/e/[entity]/p/[project]'>) {
  const { entity, project } = await params;
  return projectTitle(entity, project);
}

export default async function ProjectPage({ params }: PageProps<'/e/[entity]/p/[project]'>) {
  const { entity, project } = await params;
  const user = await requireUser(projectPath(entity, project));
  const ctx = await getCtx();
  const actor = currentActor(user);
  const p = await orNotFound(projectIdBySlug(ctx, entity, project).then((id) => getProject(ctx, actor, id)));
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
            {roleAtLeast(p.role, 'owner') ? (
              <Button asChild><Link href={`${projectPath(p.entity_slug, p.slug)}/share`}><Share2Icon />Share</Link></Button>
            ) : (
              <Button variant="outline" asChild><Link href={`${projectPath(p.entity_slug, p.slug)}/share`}><UsersIcon />People</Link></Button>
            )}
          </>
        )}
      />

      <Section title="Artifacts" flush>
        {artifacts.length ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Artifact</TableHead>
                <TableHead className="w-28 text-right">Versions</TableHead>
                <TableHead className="w-36 text-right">Updated</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {artifacts.map((a) => (
                <TableRow key={a.id}>
                  <TableCell>
                    <div className="grid min-w-0 gap-1">
                      <span className="flex min-w-0 items-center gap-2"><KindIcon kind={a.kind} /><Link className="truncate font-medium hover:underline" href={artifactPath(p.entity_slug, a.slug)}>{a.title}</Link></span>
                      <TagList tags={tags.get(`artifact:${a.id}`) ?? []} />
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-right tabular-nums text-muted-foreground">{versions.get(a.id) ?? 0}</TableCell>
                  <TableCell className="whitespace-nowrap text-right tabular-nums text-muted-foreground">{fmtDate(a.updated_at)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : <Empty>No artifacts yet. Agents publish into this project over MCP.</Empty>}
      </Section>
    </Page>
  );
}
