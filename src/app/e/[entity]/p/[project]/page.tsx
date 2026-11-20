import { projectTitle } from '@/web/titles';
import Link from 'next/link';
import { ArchiveIcon, ArchiveRestoreIcon, SettingsIcon, Share2Icon } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Separator } from '@/components/ui/separator';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { roleAtLeast } from '@/domain/access';
import { countVersions, listArtifacts } from '@/domain/artifacts';
import { artifactPath, projectIdBySlug, projectPath } from '@/domain/locate';
import { getProject } from '@/domain/projects';
import { tagEditorData, tagsFor } from '@/domain/tags';
import { renameProjectForm, setProjectArchivedForm, setTagsForm } from '@/web/actions';
import { ActionForm } from '@/web/ui';
import { KindIcon } from '@/web/kind-icon';
import { TagEditor, TagList } from '@/web/tags';
import { getCtx } from '@/runtime';
import { Empty, Field, Page, PageHeader, Section, roleBadge } from '@/web/page';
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
  const isOwner = roleAtLeast(p.role, 'owner');
  const archive = (archived: boolean) => (
    <ActionForm
      action={setProjectArchivedForm}
      {...(archived && { confirm: { title: `Archive “${p.name}”?`, description: 'It leaves the entity list and takes no new artifacts or versions until you unarchive it. Everything in it stays readable and commentable.', action: 'Archive' } })}
    >
      <input type="hidden" name="projectId" value={p.id} />
      <input type="hidden" name="archived" value={archived ? '1' : '0'} />
      <Button variant="outline" size="sm" type="submit">{archived ? <><ArchiveIcon />Archive project</> : <><ArchiveRestoreIcon />Unarchive</>}</Button>
    </ActionForm>
  );

  return (
    <Page>
      <PageHeader
        crumbs={[{ href: '/', label: 'Home' }, { href: `/e/${p.entity_slug}`, label: p.entity_slug }, { label: p.slug }]}
        title={p.name}
        description={(
          <span className="flex flex-wrap items-center gap-2">
            Your role {roleBadge(p.role)}
            {p.archived_at && <Badge variant="secondary"><ArchiveIcon />archived</Badge>}
            <TagList tags={tags.get(`project:${p.id}`) ?? []} />
          </span>
        )}
        actions={(
          <>
            {editor && <TagEditor type="project" id={p.id} current={tags.get(`project:${p.id}`) ?? []} {...editor} action={setTagsForm} />}
            <Button asChild><Link href={`${projectPath(p.entity_slug, p.slug)}/share`} scroll={false}><Share2Icon />Share</Link></Button>
            {isOwner && (
              <Popover>
                <PopoverTrigger asChild><Button variant="outline"><SettingsIcon />Manage</Button></PopoverTrigger>
                <PopoverContent align="end" className="grid w-80 gap-4">
                  <ActionForm action={renameProjectForm} className="grid gap-3">
                    <input type="hidden" name="projectId" value={p.id} />
                    <Field label="Name" htmlFor="project-name" hint="The link stays the same.">
                      <Input id="project-name" name="name" required defaultValue={p.name} key={p.name} />
                    </Field>
                    <Button type="submit" size="sm" className="justify-self-start">Rename</Button>
                  </ActionForm>
                  <Separator />
                  {archive(!p.archived_at)}
                </PopoverContent>
              </Popover>
            )}
          </>
        )}
      />

      {p.archived_at && (
        <Alert>
          <ArchiveIcon />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>Archived {fmtDate(p.archived_at)}. It’s hidden from the entity list and takes no new artifacts or versions; everything here stays readable and commentable.</span>
            {isOwner && archive(false)}
          </AlertDescription>
        </Alert>
      )}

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
