import { artifactTitle } from '@/web/titles';
import Link from 'next/link';
import { DownloadIcon, GitCompareIcon, RotateCcwIcon, SettingsIcon, Share2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Separator } from '@/components/ui/separator';
import { roleAtLeast } from '@/domain/access';
import { loadViewer } from '@/content/viewer';
import { artifactIdBySlug, artifactPath, projectPath } from '@/domain/locate';
import { listProjects } from '@/domain/projects';
import { getCtx } from '@/runtime';
import { listThreads } from '@/domain/comments';
import { tagEditorData, tagsFor } from '@/domain/tags';
import { KindBadge } from '@/web/kind-icon';
import { TagEditor, TagList } from '@/web/tags';
import {
  addCommentForm, deleteArtifactForm, deleteCommentForm, editCommentForm, moveArtifactForm, NONE, openArtifactLink, replyCommentForm, resolveCommentForm, restoreVersionForm, setTagsForm,
} from '@/web/actions';
import { CommentsProvider, CommentsToggle, ViewerBody } from '@/web/comments';
import { ChromeProvider, CollapseToolbarButton, PagesMenu, PresentButton, PrintButton, ViewerToolbar } from '@/web/viewer-chrome';
import { Breadcrumbs, Field } from '@/web/page';
import { currentActor, fmtDate, orNotFound, requireUser } from '@/web/session';
import { ActionForm, CopyButton, FormSelect, VersionSelect } from '@/web/ui';

export async function generateMetadata({ params }: PageProps<'/e/[entity]/a/[artifact]'>) {
  const { entity, artifact } = await params;
  return artifactTitle(entity, artifact);
}

export default async function ArtifactPage({ params, searchParams }: PageProps<'/e/[entity]/a/[artifact]'>) {
  const { entity, artifact: slug } = await params;
  const sp = await searchParams;
  const requested = typeof sp.v === 'string' && /^\d+$/.test(sp.v) ? Number(sp.v) : undefined;
  const user = await requireUser(`${artifactPath(entity, slug)}${requested ? `?v=${requested}` : ''}`);
  const ctx = await getCtx();
  const v = await orNotFound(artifactIdBySlug(ctx, entity, slug).then((id) => loadViewer(ctx, currentActor(user), { artifactId: id, version: requested })));
  const { artifact, version, breadcrumb } = v;
  const self = artifactPath(breadcrumb.entity.slug, artifact.slug);
  const link = `${ctx.config.appUrl}${self}${requested ? `?v=${version.number}` : ''}`;
  const prev = v.versions.find((x) => x.number < version.number);
  const canRestore = roleAtLeast(v.role, 'editor') && version.number !== v.versions[0]?.number;
  const isOwner = roleAtLeast(v.role, 'owner');
  const projects = isOwner ? await listProjects(ctx, currentActor(user), artifact.entity_id) : [];
  const back = breadcrumb.project ? projectPath(breadcrumb.entity.slug, breadcrumb.project.slug) : `/e/${breadcrumb.entity.slug}`;
  const threads = await listThreads(ctx, currentActor(user), { artifactId: artifact.id, version: version.number });
  const openThreads = threads.filter((t) => !t.root.resolvedAt).length;
  const tags = (await tagsFor(ctx, [{ type: 'artifact', id: artifact.id }])).get(`artifact:${artifact.id}`) ?? [];
  const tagEditor = roleAtLeast(v.role, 'editor') ? await tagEditorData(ctx, currentActor(user), artifact.entity_id) : null;

  return (
    // Full-height viewer under the 3.5rem top bar.
    <CommentsProvider hasComments={threads.length > 0}>
    <ChromeProvider>
    <main className="flex h-[calc(100dvh-3.5rem)] flex-col">
      <ViewerToolbar>
        <div className="mx-auto flex max-w-5xl flex-wrap items-end justify-between gap-3 px-4 py-3">
          <div className="grid min-w-0 gap-0.5">
            <Breadcrumbs items={[
              { href: '/', label: 'Home' },
              { href: `/e/${breadcrumb.entity.slug}`, label: breadcrumb.entity.slug },
              ...(breadcrumb.project ? [{ href: back, label: breadcrumb.project.slug }] : []),
            ]} />
            <h1 className="flex items-center gap-2 truncate text-sm font-semibold tracking-tight">
              <span className="truncate">{artifact.title}</span>
              <KindBadge kind={artifact.kind} />
            </h1>
            <p className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span className="truncate">v{version.number} · {fmtDate(version.created_at)}{version.message ? ` · ${version.message}` : ''}</span>
              <TagList tags={tags} />
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <VersionSelect
              base={self}
              current={version.number}
              versions={v.versions.map((x) => ({ number: x.number, label: `v${x.number} · ${fmtDate(x.created_at)} · ${x.author}` }))}
            />
            {prev && (
              <Button variant="outline" size="sm" asChild>
                <Link href={`${self}/diff?from=${prev.number}&to=${version.number}`}><GitCompareIcon />Diff</Link>
              </Button>
            )}
            {canRestore && (
              <ActionForm
                action={restoreVersionForm}
                confirm={{ title: `Make v${version.number} current?`, description: `Publishes v${version.number}’s content as a new version. Nothing is deleted.`, action: 'Make current' }}
              >
                <input type="hidden" name="artifactId" value={artifact.id} />
                <input type="hidden" name="version" value={version.number} />
                <input type="hidden" name="expectedVersion" value={v.versions[0].number} />
                <input type="hidden" name="returnTo" value={self} />
                <Button variant="outline" size="sm" type="submit"><RotateCcwIcon />Make current</Button>
              </ActionForm>
            )}
            <Button variant="outline" size="sm" asChild>
              <a href={`${self}/download?v=${version.number}`} download><DownloadIcon />Download</a>
            </Button>
            {v.pages.length > 1 && <PagesMenu key={v.version.id} pages={v.pages} frameSrc={v.frameSrc} />}
            <CommentsToggle openCount={openThreads} />
            {tagEditor && <TagEditor type="artifact" id={artifact.id} current={tags} {...tagEditor} action={setTagsForm} triggerSize="sm" />}
            <CopyButton text={link} label="Copy link" />
            <PrintButton />
            <PresentButton />
            {isOwner && (
              <Button size="sm" asChild><Link href={`${self}/share`}><Share2Icon />Share</Link></Button>
            )}
            {isOwner && (
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" size="sm"><SettingsIcon />Manage</Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="grid w-80 gap-4">
                  {v.canMove && <><ActionForm action={moveArtifactForm} className="grid gap-3">
                    <input type="hidden" name="artifactId" value={artifact.id} />
                    <Field label="Move to" htmlFor="move-to" hint="The artifact keeps its own sharing; in a project, the project's members get access too.">
                      <FormSelect
                        id="move-to"
                        name="toProjectId"
                        defaultValue={artifact.project_id ?? NONE}
                        options={[{ value: NONE, label: 'No project (own sharing)' }, ...projects.map((p) => ({ value: p.id, label: p.name }))]}
                      />
                    </Field>
                    <div><Button variant="outline" size="sm" type="submit">Move</Button></div>
                  </ActionForm>
                  <Separator /></>}
                  <ActionForm
                    action={deleteArtifactForm}
                    confirm={{ title: `Delete “${artifact.title}”?`, description: 'It can be restored for 30 days from the entity page.', action: 'Delete' }}
                  >
                    <input type="hidden" name="artifactId" value={artifact.id} />
                    <input type="hidden" name="returnTo" value={back} />
                    <Button variant="destructive" size="sm" type="submit">Delete artifact</Button>
                  </ActionForm>
                </PopoverContent>
              </Popover>
            )}
            <CollapseToolbarButton />
          </div>
        </div>
      </ViewerToolbar>
      <ViewerBody
        frameSrc={v.frameSrc}
        title={artifact.title}
        artifactId={artifact.id}
        version={version.number}
        threads={threads}
        canComment={roleAtLeast(v.role, 'commenter')}
        actions={{ add: addCommentForm, reply: replyCommentForm, edit: editCommentForm, remove: deleteCommentForm, resolve: resolveCommentForm }}
        openLink={openArtifactLink}
      />
    </main>
    </ChromeProvider>
    </CommentsProvider>
  );
}
