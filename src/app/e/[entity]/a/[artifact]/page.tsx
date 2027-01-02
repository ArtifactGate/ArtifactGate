import { artifactTitle } from '@/web/titles';
import Link from 'next/link';
import { EyeIcon, GitCompareIcon, RotateCcwIcon, SettingsIcon, Share2Icon, HistoryIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Separator } from '@/components/ui/separator';
import { roleAtLeast } from '@/domain/access';
import { loadViewer } from '@/content/viewer';
import { artifactPulse } from '@/domain/activity';
import { artifactIdBySlug, artifactPath, folderPath, projectPath } from '@/domain/locate';
import { getCtx } from '@/runtime';
import { listThreads } from '@/domain/comments';
import { pendingDispatchesForArtifact } from '@/domain/dispatch';
import { tagEditorData, tagsFor } from '@/domain/tags';
import { KindBadge } from '@/web/kind-icon';
import { TagEditor, TagList } from '@/web/tags';
import {
  addCommentForm, cancelDispatchForm, deleteArtifactForm, deleteCommentForm, editCommentForm, enqueueDispatchForm, moveArtifactForm, openArtifactLink, replyCommentForm, resolveAllForm, resolveCommentForm, restoreVersionForm, setTagsForm,
} from '@/web/actions';
import { CommentsProvider, ViewerBody } from '@/web/viewer/comments';
import { ChromeProvider, CollapseToolbarButton, PrintButton, ToolbarLabel as Label, ViewerToolbar } from '@/web/viewer/viewer-chrome';
import { Field } from '@/web/page';
import { currentActor, fmtDate, orNotFound, requireUser } from '@/web/session';
import { ActionForm, FormSelect, VersionSelect } from '@/web/ui';

export async function generateMetadata({ params }: PageProps<'/e/[entity]/a/[artifact]'>) {
  const { entity, artifact } = await params;
  return artifactTitle(entity, artifact);
}

export default async function ArtifactPage({ params, searchParams }: PageProps<'/e/[entity]/a/[artifact]'>) {
  const { entity, artifact: slug } = await params;
  const sp = await searchParams;
  const requested = typeof sp.v === 'string' && /^\d+$/.test(sp.v) ? Number(sp.v) : undefined;
  const returnQuery = new URLSearchParams({ ...(requested && { v: String(requested) }), ...(typeof sp.page === 'string' && { page: sp.page }) });
  const user = await requireUser(`${artifactPath(entity, slug)}${returnQuery.size ? `?${returnQuery}` : ''}`);
  const ctx = await getCtx();
  const v = await orNotFound(artifactIdBySlug(ctx, entity, slug).then((id) => loadViewer(ctx, currentActor(user), { artifactId: id, version: requested })));
  const { artifact, version, breadcrumb } = v;
  const pulse = await artifactPulse(ctx, currentActor(user), artifact.id); // the live poll's starting point
  const self = artifactPath(breadcrumb.entity.slug, artifact.slug);
  const prev = v.versions.find((x) => x.number < version.number);
  const archivedProject = !!breadcrumb.project?.archived_at; // takes no new versions: don't offer Make current
  const canRestore = roleAtLeast(v.role, 'editor') && version.number !== v.versions[0]?.number && !archivedProject;
  const isOwner = roleAtLeast(v.role, 'owner');
  const folder = breadcrumb.folders?.at(-1);
  const back = folder ? folderPath(breadcrumb.entity.slug, folder.slug)
    : breadcrumb.project ? projectPath(breadcrumb.entity.slug, breadcrumb.project.slug) : `/e/${breadcrumb.entity.slug}`;
  const [threads, dispatches, tagMap] = await Promise.all([
    listThreads(ctx, currentActor(user), { artifactId: artifact.id, version: version.number }),
    pendingDispatchesForArtifact(ctx, currentActor(user), artifact.id),
    tagsFor(ctx, [{ type: 'artifact', id: artifact.id }]),
  ]);
  const tags = tagMap.get(`artifact:${artifact.id}`) ?? [];
  const tagEditor = roleAtLeast(v.role, 'editor') ? await tagEditorData(ctx, currentActor(user), artifact.entity_id) : null;

  return (
    // Full-height viewer under the 3.5rem top bar.
    <CommentsProvider hasComments={threads.length > 0}>
    <ChromeProvider>
    <main className="flex h-[calc(100dvh-3.5rem)] flex-col">
      <ViewerToolbar
        summary={<>
          <h1 className="flex min-w-0 items-center gap-2 text-sm font-semibold tracking-tight">
            <span className="truncate">{artifact.title}</span>
            <KindBadge kind={artifact.kind} />
          </h1>
          <span className="shrink-0 text-xs text-muted-foreground">v{version.number}</span>
        </>}
      >
        {/* One line on desktop: where it is and what it is on the left, actions on the right. Secondary actions are
            icon-only (named by aria-label/title) until 2xl; below md the two halves wrap. */}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-1.5">
          <div className="flex min-w-0 flex-1 items-center gap-2 max-md:basis-full">
            <nav aria-label="Breadcrumb" className="hidden shrink-0 items-center gap-1.5 text-xs text-muted-foreground lg:flex">
              <Link href={`/e/${breadcrumb.entity.slug}`} className="hover:text-foreground">{breadcrumb.entity.slug}</Link>
              <span aria-hidden>/</span>
              {breadcrumb.project && <><Link href={projectPath(breadcrumb.entity.slug, breadcrumb.project.slug)} className="max-w-40 truncate hover:text-foreground">{breadcrumb.project.slug}</Link><span aria-hidden>/</span></>}
              {breadcrumb.folders?.map((f) => <span key={f.id} className="contents"><Link href={folderPath(breadcrumb.entity.slug, f.slug)} className="max-w-40 truncate hover:text-foreground">{f.name}</Link><span aria-hidden>/</span></span>)}
            </nav>
            <h1 className="flex min-w-0 items-center gap-2 text-sm font-semibold tracking-tight" title={version.message ? `v${version.number}: ${version.message}` : undefined}>
              <span className="truncate">{artifact.title}</span>
              <KindBadge kind={artifact.kind} />
            </h1>
            {archivedProject && <span className="shrink-0 text-xs text-muted-foreground" title="Its project is archived: no new versions until it's unarchived">archived project</span>}
            <TagList tags={tags} className="hidden shrink-0 flex-nowrap 2xl:flex" />
          </div>
          <div className="flex flex-wrap items-center gap-1.5 md:shrink-0">
            <VersionSelect
              base={self}
              current={version.number}
              versions={v.versions.map((x) => ({ number: x.number, label: `v${x.number} · ${fmtDate(x.created_at)} · ${x.author}` }))}
            />
            {prev && (
              <Button variant="outline" size="sm" asChild>
                <Link href={`${self}/diff?from=${prev.number}&to=${version.number}`} aria-label="Diff" title="Diff with the previous version"><GitCompareIcon /><Label>Diff</Label></Link>
              </Button>
            )}
            {canRestore && (
              <ActionForm
                action={restoreVersionForm}
                confirm={{ title: `Make v${version.number} current?`, description: `Publishes v${version.number}’s content as a new version. Nothing is deleted.`, action: 'Make current', safe: true }}
              >
                <input type="hidden" name="artifactId" value={artifact.id} />
                <input type="hidden" name="version" value={version.number} />
                <input type="hidden" name="expectedVersion" value={v.versions[0].number} />
                <input type="hidden" name="returnTo" value={self} />
                <Button variant="outline" size="sm" type="submit"><RotateCcwIcon />Make current</Button>
              </ActionForm>
            )}
            <Button variant="outline" size="sm" asChild>
              <Link href={`${self}/activity`} aria-label="Activity" title="Activity"><HistoryIcon /><Label>Activity</Label></Link>
            </Button>
            {roleAtLeast(v.role, 'editor') && (
              <Button variant="outline" size="sm" asChild>
                <Link href={`${self}/views`} aria-label="Views" title="Views"><EyeIcon /><Label>Views</Label></Link>
              </Button>
            )}
            {tagEditor && <TagEditor type="artifact" id={artifact.id} current={tags} {...tagEditor} action={setTagsForm} triggerSize="sm" />}
            <PrintButton />
            <Button size="sm" asChild><Link href={`${self}/share${requested ? `?v=${version.number}` : ''}`} scroll={false}><Share2Icon />Share</Link></Button>
            {isOwner && (
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" size="sm"><SettingsIcon /><span className="sr-only sm:not-sr-only">Manage</span></Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="grid w-80 gap-4">
                  {v.moveTo && <><ActionForm action={moveArtifactForm} className="grid gap-3">
                    <input type="hidden" name="artifactId" value={artifact.id} />
                    <Field label="Move to" htmlFor="move-to" hint="Access follows the place: it keeps its own sharing, and people with access to the project or folder it lands in get access too.">
                      <FormSelect id="move-to" name="to" defaultValue={v.moveTo.current} options={v.moveTo.options} />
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
        pages={v.pages}
        pageTitles={v.pageTitles}
        initialPage={typeof sp.page === 'string' ? sp.page : undefined}
        userId={user.userId}
        pulse={pulse}
        watermark={v.watermark}
        {...(v.file && { file: { ...v.file, downloadHref: `${self}/download?v=${version.number}` } })}
        title={artifact.title}
        artifactId={artifact.id}
        version={version.number}
        threads={threads}
        dispatches={dispatches}
        canComment={roleAtLeast(v.role, 'commenter')}
        actions={{
          add: addCommentForm,
          reply: replyCommentForm,
          edit: editCommentForm,
          remove: deleteCommentForm,
          resolve: resolveCommentForm,
          resolveAll: resolveAllForm,
          enqueueDispatch: enqueueDispatchForm,
          cancelDispatch: cancelDispatchForm,
        }}
        openLink={openArtifactLink}
      />
    </main>
    </ChromeProvider>
    </CommentsProvider>
  );
}
