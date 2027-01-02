import { entityTitle } from '@/web/titles';
import Form from 'next/form';
import Link from 'next/link';
import { ArchiveIcon, MessageSquareIcon, PlusIcon, SearchIcon, SettingsIcon, Share2Icon, XIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { listDeletedArtifacts } from '@/domain/artifacts';
import { listDeletedFolders } from '@/domain/folders';
import type { BrowseItem } from '@/domain/browse';
import { browseEntity } from '@/domain/browse';
import { resolveEntity } from '@/domain/entities';
import { artifactPath, folderPath, projectPath } from '@/domain/locate';
import { listTags } from '@/domain/tags';
import { getCtx } from '@/runtime';
import { cn } from '@/lib/utils';
import { createProjectForm, restoreArtifactForm, restoreFolderForm } from '@/web/actions';
import { Highlight } from '@/web/highlight';
import { Empty, Page, PageHeader, Row, RowList, Section } from '@/web/page';
import { currentActor, fmtDate, orNotFound, requireUser } from '@/web/session';
import { KindIcon } from '@/web/kind-icon';
import { TagList } from '@/web/tags';
import { ActionForm } from '@/web/ui';

type View = { q: string; tags: string[]; match: 'all' | 'any'; deep: boolean; sort: 'updated' | 'name' | 'comments'; open: boolean; archived: boolean };

const list = (v: unknown) => (Array.isArray(v) ? v : typeof v === 'string' ? [v] : []).filter((x): x is string => typeof x === 'string' && !!x.trim());

/** Builds the URL for this page with some filter fields changed (filters live in the URL so views are shareable). */
function href(slug: string, v: View, patch: Partial<View>): string {
  const n = { ...v, ...patch };
  const p = new URLSearchParams();
  if (n.q) p.set('q', n.q);
  for (const t of n.tags) p.append('tag', t);
  if (n.tags.length && n.match === 'any') p.set('match', 'any');
  if (n.tags.length && n.deep) p.set('deep', '1');
  if (n.sort !== 'updated') p.set('sort', n.sort);
  if (n.open) p.set('open', '1');
  if (n.archived) p.set('archived', '1');
  const qs = p.toString();
  return `/e/${slug}${qs ? `?${qs}` : ''}`;
}

function Chip({ href: to, active, children }: { href: string; active: boolean; children: React.ReactNode }) {
  return (
    <Link
      href={to}
      aria-pressed={active}
      className={cn(
        'inline-flex h-7 pointer-coarse:h-8 items-center gap-1 rounded-full border px-2.5 text-xs transition-colors',
        active ? 'border-foreground bg-foreground text-background' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
      )}
    >
      {children}
    </Link>
  );
}

export async function generateMetadata({ params }: PageProps<'/e/[entity]'>) {
  return entityTitle((await params).entity);
}

export default async function EntityPage({ params, searchParams }: PageProps<'/e/[entity]'>) {
  const { entity: slug } = await params;
  const sp = await searchParams;
  const user = await requireUser(`/e/${slug}`);
  const ctx = await getCtx();
  const actor = currentActor(user);
  const e = await orNotFound(resolveEntity(ctx, actor, slug));
  const view: View = {
    q: typeof sp.q === 'string' ? sp.q.slice(0, 200) : '',
    tags: list(sp.tag),
    match: sp.match === 'any' ? 'any' : 'all',
    deep: sp.deep === '1',
    sort: sp.sort === 'name' || sp.sort === 'comments' ? sp.sort : 'updated',
    open: sp.open === '1',
    archived: sp.archived === '1',
  };
  const filtered = !!(view.q || view.tags.length || view.open || view.archived);
  const [items, tags, trash] = await Promise.all([
    browseEntity(ctx, actor, { entityId: e.id, ...view, openOnly: view.open }),
    listTags(ctx, actor, e.id),
    listDeletedArtifacts(ctx, actor, { entityId: e.id }),
  ]);
  const deletedFolders = await listDeletedFolders(ctx, actor, { entityId: e.id });
  const isOn = (t: string) => view.tags.some((x) => x.toLowerCase() === t.toLowerCase());

  return (
    <Page>
      <PageHeader
        crumbs={[{ href: '/', label: 'Home' }, { label: e.slug }]}
        title={e.name}
        actions={e.role === 'admin' && (
          <Button variant="outline" asChild><Link href={`/e/${e.slug}/settings`}><SettingsIcon />Entity settings</Link></Button>
        )}
      />

      <Section
        title="Projects and artifacts"
        description="Artifacts inside projects and folders are reached through them; search and tag filters include them."
        flush
        stackAction
        action={e.role !== 'guest' && (
          <ActionForm action={createProjectForm} className="flex gap-2">
            <input type="hidden" name="entityId" value={e.id} />
            <Input name="name" required placeholder="New project name" aria-label="New project name" className="sm:w-56" />
            <Button type="submit"><PlusIcon />Create</Button>
          </ActionForm>
        )}
      >
        <div className="grid gap-3 border-b px-(--card-spacing) py-3">
          <Form action={`/e/${e.slug}`} role="search" className="flex gap-2">
            {view.tags.map((t) => <input key={t} type="hidden" name="tag" value={t} />)}
            {view.tags.length > 0 && view.match === 'any' && <input type="hidden" name="match" value="any" />}
            {view.tags.length > 0 && view.deep && <input type="hidden" name="deep" value="1" />}
            {view.sort !== 'updated' && <input type="hidden" name="sort" value={view.sort} />}
            {view.open && <input type="hidden" name="open" value="1" />}
            {view.archived && <input type="hidden" name="archived" value="1" />}
            <Input key={view.q} type="search" name="q" defaultValue={view.q} placeholder="Search titles and content" aria-label="Search titles and content" />
            <Button variant="outline" size="icon" type="submit" aria-label="Search"><SearchIcon /></Button>
          </Form>
          {(tags.length > 0 || view.tags.length > 0) && (
            <div className="flex flex-wrap items-center gap-1.5" aria-label="Filter by tag">
              {tags.map((t) => (
                <Chip key={t.id} active={isOn(t.name)} href={href(e.slug, view, { tags: isOn(t.name) ? view.tags.filter((x) => x.toLowerCase() !== t.name.toLowerCase()) : [...view.tags, t.name] })}>
                  {t.name}<span className="tabular-nums opacity-70">{t.projectCount + t.artifactCount}</span>
                </Chip>
              ))}
              {/* Tags in the URL that no longer exist here (renamed, merged, deleted): show them so they can be removed. */}
              {view.tags.filter((x) => !tags.some((t) => t.name.toLowerCase() === x.toLowerCase())).map((x) => (
                <Chip key={`stale-${x}`} active href={href(e.slug, view, { tags: view.tags.filter((y) => y !== x) })}>
                  {x}<XIcon className="size-3" />
                </Chip>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
            {view.tags.length > 1 && (
              <span className="flex items-center gap-1">
                Match
                <Chip active={view.match === 'all'} href={href(e.slug, view, { match: 'all' })}>all tags</Chip>
                <Chip active={view.match === 'any'} href={href(e.slug, view, { match: 'any' })}>any tag</Chip>
              </span>
            )}
            {view.tags.length > 0 && (
              <Chip active={view.deep} href={href(e.slug, view, { deep: !view.deep })}>Include artifacts in matching projects</Chip>
            )}
            <span className="flex items-center gap-1">
              Show
              <Chip active={view.open} href={href(e.slug, view, { open: !view.open })}><MessageSquareIcon className="size-3" />open comments</Chip>
              <Chip active={view.archived} href={href(e.slug, view, { archived: !view.archived })}><ArchiveIcon className="size-3" />archived</Chip>
            </span>
            <span className="flex items-center gap-1">
              Sort
              <Chip active={view.sort === 'updated'} href={href(e.slug, view, { sort: 'updated' })}>recent</Chip>
              <Chip active={view.sort === 'name'} href={href(e.slug, view, { sort: 'name' })}>name</Chip>
              <Chip active={view.sort === 'comments'} href={href(e.slug, view, { sort: 'comments' })}>latest comment</Chip>
            </span>
            {filtered && (
              <Link href={href(e.slug, view, { q: '', tags: [], match: 'all', deep: false, open: false, archived: false })} className="inline-flex items-center gap-1 hover:text-foreground">
                <XIcon className="size-3.5" />Clear filters
              </Link>
            )}
          </div>
        </div>

        {items.length ? (
          <RowList>
            {items.map((i) => (
              <Row key={`${i.type}:${i.id}`}>
                <div className="flex min-w-0 items-start gap-3">
                  <KindIcon kind={i.type === 'artifact' ? i.kind ?? 'html' : i.type} className="mt-0.5" />
                  <div className="grid min-w-0 gap-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <Link className="truncate font-medium hover:underline" href={itemPath(e.slug, i)}>
                        {view.q ? <Highlight text={i.title} query={view.q} /> : i.title}
                      </Link>
                      {i.match === 'content' && <Badge variant="outline">content match</Badge>}
                      {i.archived && <Badge variant="secondary"><ArchiveIcon />archived</Badge>}
                      {i.openComments > 0 && (
                        <Badge variant="outline" title={`${i.openComments} open comment thread${i.openComments === 1 ? '' : 's'}`}>
                          <MessageSquareIcon />{i.openComments}<span className="sr-only"> open comment thread{i.openComments === 1 ? '' : 's'}</span>
                        </Badge>
                      )}
                    </div>
                    {view.q && i.snippet && (
                      <p className="line-clamp-2 text-xs text-muted-foreground">
                        <Highlight text={i.snippet} query={view.q} />
                      </p>
                    )}
                    <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      {(i.projectName || !!i.folderNames?.length) && <span>in {[i.projectName, ...(i.folderNames ?? [])].filter(Boolean).join(' / ')}</span>}
                      <span>updated {fmtDate(i.updatedAt)}</span>
                      {i.lastCommentAt && <span>commented {fmtDate(i.lastCommentAt)}</span>}
                      <TagList tags={i.tags} />
                    </span>
                  </div>
                </div>
                {!i.projectId && !i.folderNames?.length && (
                  <Button variant="outline" size="sm" asChild><Link href={`${itemPath(e.slug, i)}/share`}><Share2Icon />Share</Link></Button>
                )}
              </Row>
            ))}
          </RowList>
        ) : (
          <Empty>{filtered ? 'Nothing matches these filters.' : 'No projects or entity-level artifacts you can see yet. Agents publish here over MCP.'}</Empty>
        )}
      </Section>

      {(trash.length > 0 || deletedFolders.length > 0) && (
        <Section title="Recently deleted" description="Restorable for 30 days, then removed for good." flush>
          <RowList>
            {deletedFolders.map((f) => (
              <Row key={f.id}>
                <div className="flex min-w-0 items-start gap-3">
                  <KindIcon kind="folder" className="mt-0.5" />
                  <div className="grid min-w-0">
                    <span className="truncate font-medium">{f.name}</span>
                    <span className="text-xs text-muted-foreground">folder · {f.artifacts} artifact{f.artifacts === 1 ? '' : 's'} with it · deleted {fmtDate(f.deleted_at)}</span>
                  </div>
                </div>
                <ActionForm action={restoreFolderForm}>
                  <input type="hidden" name="folderId" value={f.id} />
                  <Button variant="outline" size="sm" type="submit">Restore</Button>
                </ActionForm>
              </Row>
            ))}
            {trash.map((a) => (
              <Row key={a.id}>
                <div className="flex min-w-0 items-start gap-3">
                  <KindIcon kind={a.kind} className="mt-0.5" />
                  <div className="grid min-w-0">
                    <span className="truncate font-medium">{a.title}</span>
                    <span className="text-xs text-muted-foreground">deleted {fmtDate(a.deleted_at)}</span>
                  </div>
                </div>
                <ActionForm action={restoreArtifactForm}>
                  <input type="hidden" name="artifactId" value={a.id} />
                  <Button variant="outline" size="sm" type="submit">Restore</Button>
                </ActionForm>
              </Row>
            ))}
          </RowList>
        </Section>
      )}
    </Page>
  );
}

const itemPath = (entitySlug: string, i: BrowseItem) =>
  (i.type === 'project' ? projectPath : i.type === 'folder' ? folderPath : artifactPath)(entitySlug, i.slug);
