import Link from 'next/link';
import { BotIcon, CheckCircle2Icon, MessageSquareIcon, ReplyIcon, RotateCcwIcon, UploadIcon } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { listActivity, type ActivityItem } from '@/domain/activity';
import { getArtifact } from '@/domain/artifacts';
import { artifactIdBySlug, artifactPath } from '@/domain/locate';
import { getCtx } from '@/runtime';
import { Empty, Page, PageHeader } from '@/web/page';
import { currentActor, orNotFound, requireUser } from '@/web/session';
import { artifactTitle } from '@/web/titles';

export async function generateMetadata({ params }: PageProps<'/e/[entity]/a/[artifact]/activity'>) {
  const { entity, artifact } = await params;
  return artifactTitle(entity, artifact, 'Activity · ');
}

const ICON: Record<ActivityItem['type'], typeof UploadIcon> = {
  published: UploadIcon, restored: RotateCcwIcon, commented: MessageSquareIcon, replied: ReplyIcon, resolved: CheckCircle2Icon,
};
const when = (iso: string) => new Date(iso).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }) + ' UTC';

function line(a: ActivityItem): string {
  switch (a.type) {
    case 'published': return `published v${a.version}${a.message ? ` — ${a.message}` : ''}`;
    case 'restored': return `made an old version current as v${a.version} (${a.message})`;
    case 'commented': return 'started a thread';
    case 'replied': return 'replied';
    case 'resolved': return 'resolved a thread';
  }
}

/** Who published, commented and resolved what, newest first (anyone who can view the artifact). */
export default async function ActivityPage({ params }: PageProps<'/e/[entity]/a/[artifact]/activity'>) {
  const { entity, artifact } = await params;
  const base = artifactPath(entity, artifact);
  const user = await requireUser(`${base}/activity`);
  const ctx = await getCtx();
  const actor = currentActor(user);
  const id = await orNotFound(artifactIdBySlug(ctx, entity, artifact));
  const { artifact: a } = await orNotFound(getArtifact(ctx, actor, { artifactId: id }));
  const items = await orNotFound(listActivity(ctx, actor, { artifactId: id }));
  return (
    <Page>
      <PageHeader crumbs={[{ href: base, label: a.title }, { label: 'Activity' }]} title="Activity" description="Versions, comments and resolutions, newest first." />
      {items.length ? (
        <Card className="gap-0 py-0">
          <ol className="divide-y">
            {items.map((it, i) => {
              const Icon = ICON[it.type];
              const target = it.version ? `${base}?v=${it.version}` : base;
              return (
                <li key={`${it.at}-${i}`} className="flex gap-3 px-(--card-spacing) py-3">
                  <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  <div className="grid min-w-0 gap-0.5">
                    <p className="text-sm">
                      <span className="font-medium">{it.who}</span>
                      {it.viaToken && <span title="through an API token (agent)"> <BotIcon aria-label="agent" className="inline size-3.5 align-[-2px] text-muted-foreground" /></span>}
                      {' '}<Link href={target} className="hover:underline">{line(it)}</Link>
                    </p>
                    {it.excerpt && <p className="truncate text-sm text-muted-foreground">“{it.excerpt}”</p>}
                    <time dateTime={it.at} className="text-xs text-muted-foreground">{when(it.at)}</time>
                  </div>
                </li>
              );
            })}
          </ol>
        </Card>
      ) : <Empty>Nothing yet.</Empty>}
    </Page>
  );
}
