import { artifactTitle } from '@/web/titles';
import Link from 'next/link';
import { DownloadIcon, EyeIcon, GitCompareIcon, RotateCcwIcon, SettingsIcon, Share2Icon, HistoryIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Separator } from '@/components/ui/separator';
import { roleAtLeast } from '@/domain/access';
import { loadViewer } from '@/content/viewer';
import { artifactPulse } from '@/domain/activity';
import { artifactIdBySlug, artifactPath, projectPath } from '@/domain/locate';
import { listProjects } from '@/domain/projects';
import { getCtx } from '@/runtime';
import { listThreads } from '@/domain/comments';
import { pendingDispatchesForArtifact } from '@/domain/dispatch';
import { tagEditorData, tagsFor } from '@/domain/tags';
import { KindBadge } from '@/web/kind-icon';
import { TagEditor, TagList } from '@/web/tags';
import {
  addCommentForm, cancelDispatchForm, deleteArtifactForm, deleteCommentForm, editCommentForm, enqueueDispatchForm, moveArtifactForm, NONE, openArtifactLink, replyCommentForm, resolveAllForm, resolveCommentForm, restoreVersionForm, setTagsForm,
} from '@/web/actions';
import { CommentsProvider, CommentsToggle, ViewerBody } from '@/web/comments';
import { ChromeProvider, CollapseToolbarButton, PresentButton, PrintButton, ViewerToolbar } from '@/web/viewer-chrome';
import { Breadcrumbs, Field } from '@/web/page';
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
  const projects = isOwner ? (await listProjects(ctx, currentActor(user), artifact.entity_id)).filter((p) => !p.archived_at || p.id === artifact.project_id) : [];
  const back = breadcrumb.project ? projectPath(breadcrumb.entity.slug, breadcrumb.project.slug) : `/e/${breadcrumb.entity.slug}`;
  const [threads, dispatches, tagMap] = await Promise.all([
    listThreads(ctx, currentActor(user), { artifactId: artifact.id, version: version.number }),
    pendingDispatchesForArtifact(ctx, currentActor(user), artifact.id),
    tagsFor(ctx, [{ type: 'artifact', id: artifact.id }]),
  ]);
  const openThreads = threads.filter((t) => !t.root.resolvedAt).length;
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
        pinned={<CommentsToggle openCount={openThreads} />}
      >
        <div className="mx-auto grid max-w-5xl gap-3 px-4 py-3">
          <div className="flex items-start justify-between gap-3">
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
                {archivedProject && <span title="Its project is archived: no new versions until it's unarchived">in an archived project</span>}
                <TagList tags={tags} />
              </p>
            </div>
            <CollapseToolbarButton />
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
              <a href={`${self}/download?v=${version.number}`} download><DownloadIcon />Download</a>
            </Button>
            <Button variant="outline" size="sm" asChild>
              <Link href={`${self}/activity`}><HistoryIcon />Activity</Link>
            </Button>
            {roleAtLeast(v.role, 'editor') && (
              <Button variant="outline" size="sm" asChild>
                <Link href={`${self}/views`}><EyeIcon />Views</Link>
              </Button>
            )}
            <CommentsToggle openCount={openThreads} />
            {tagEditor && <TagEditor type="artifact" id={artifact.id} current={tags} {...tagEditor} action={setTagsForm} triggerSize="sm" />}
            <PrintButton />
            <PresentButton />
            <Button size="sm" asChild><Link href={`${self}/share${requested ? `?v=${version.number}` : ''}`} scroll={false}><Share2Icon />Share</Link></Button>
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
