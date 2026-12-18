import Link from 'next/link';
import { ArchiveIcon, SettingsIcon, Share2Icon } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Separator } from '@/components/ui/separator';
import { roleAtLeast } from '@/domain/access';
import { listArtifacts } from '@/domain/artifacts';
import { folderIdBySlug, getFolder, listFolders } from '@/domain/folders';
import { folderPath, projectPath } from '@/domain/locate';
import { getCtx } from '@/runtime';
import { deleteFolderForm, renameFolderForm } from '@/web/actions';
import { FolderContents, NewFolderButton } from '@/web/folder-contents';
import { folderTitle } from '@/web/titles';
import { Field, Page, PageHeader, Section, roleBadge } from '@/web/page';
import { currentActor, orNotFound, requireUser } from '@/web/session';
import { ActionForm } from '@/web/ui';

export async function generateMetadata({ params }: PageProps<'/e/[entity]/f/[folder]'>) {
  const { entity, folder } = await params;
  return folderTitle(entity, folder);
}

export default async function FolderPage({ params }: PageProps<'/e/[entity]/f/[folder]'>) {
  const { entity, folder } = await params;
  const user = await requireUser(folderPath(entity, folder));
  const ctx = await getCtx();
  const actor = currentActor(user);
  const f = await orNotFound(folderIdBySlug(ctx, entity, folder).then((id) => getFolder(ctx, actor, id)));
  const [subfolders, artifacts] = await Promise.all([
    listFolders(ctx, actor, { projectId: f.project_id, parentId: f.id }),
    listArtifacts(ctx, actor, { folderId: f.id }),
  ]);
  const archived = !!f.project?.archived_at;
  const isEditor = roleAtLeast(f.role, 'editor');
  const isOwner = roleAtLeast(f.role, 'owner');
  // Only what the viewer may see: the project when visible, then the visible folder levels above this one.
  const above = f.path.slice(0, -1);
  const back = above.length ? folderPath(f.entity_slug, above.at(-1)!.slug) : f.project ? projectPath(f.entity_slug, f.project.slug) : `/e/${f.entity_slug}`;

  return (
    <Page>
      <PageHeader
        crumbs={[
          { href: '/', label: 'Home' },
          { href: `/e/${f.entity_slug}`, label: f.entity_slug },
          ...(f.project ? [{ href: projectPath(f.entity_slug, f.project.slug), label: f.project.slug }] : []),
          ...above.map((c) => ({ href: folderPath(f.entity_slug, c.slug), label: c.name })),
          { label: f.name },
        ]}
        title={f.name}
        description={<span className="flex flex-wrap items-center gap-2">Folder · your role {roleBadge(f.role)}</span>}
        actions={(
          <>
            {isEditor && !f.parent_id && !archived && <NewFolderButton parentId={f.id} label="New subfolder" />}
            <Button asChild><Link href={`${folderPath(f.entity_slug, f.slug)}/share`} scroll={false}><Share2Icon />Share</Link></Button>
            {isEditor && (
              <Popover>
                <PopoverTrigger asChild><Button variant="outline"><SettingsIcon />Manage</Button></PopoverTrigger>
                <PopoverContent align="end" className="grid w-80 gap-4">
                  <ActionForm action={renameFolderForm} className="grid gap-3">
                    <input type="hidden" name="folderId" value={f.id} />
                    <Field label="Name" htmlFor="folder-name" hint="The link stays the same.">
                      <Input id="folder-name" name="name" required maxLength={200} defaultValue={f.name} key={f.name} />
                    </Field>
                    <Button type="submit" size="sm" className="justify-self-start">Rename</Button>
                  </ActionForm>
                  {isOwner && (
                    <>
                      <Separator />
                      <ActionForm
                        action={deleteFolderForm}
                        confirm={{ title: `Delete “${f.name}” and everything in it?`, description: 'Its subfolders and artifacts go with it. Owners can restore it with everything for 30 days from the entity page.', action: 'Delete' }}
                      >
                        <input type="hidden" name="folderId" value={f.id} />
                        <input type="hidden" name="returnTo" value={back} />
                        <Button variant="destructive" size="sm" type="submit">Delete folder</Button>
                      </ActionForm>
                    </>
                  )}
                </PopoverContent>
              </Popover>
            )}
          </>
        )}
      />

      {archived && (
        <Alert>
          <ArchiveIcon />
          <AlertDescription>Its project is archived: no new folders, artifacts or versions until it’s unarchived. Everything here stays readable.</AlertDescription>
        </Alert>
      )}

      <Section title="Contents" flush>
        <FolderContents ctx={ctx} entitySlug={f.entity_slug} folders={subfolders} artifacts={artifacts} empty="Nothing in this folder yet." />
      </Section>
    </Page>
  );
}
