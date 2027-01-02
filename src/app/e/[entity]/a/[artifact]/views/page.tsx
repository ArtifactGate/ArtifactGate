import { Card } from '@/components/ui/card';
import { getArtifact } from '@/domain/artifacts';
import { artifactIdBySlug, artifactPath } from '@/domain/locate';
import { VIEW_DAYS, viewStats } from '@/domain/views';
import { getCtx } from '@/runtime';
import { Empty, Page, PageHeader, Section } from '@/web/page';
import { currentActor, orNotFound, requireUser } from '@/web/session';
import { artifactTitle } from '@/web/titles';
import { ViewsChart } from '@/web/viewer/views-chart';

export async function generateMetadata({ params }: PageProps<'/e/[entity]/a/[artifact]/views'>) {
  const { entity, artifact } = await params;
  return artifactTitle(entity, artifact, 'Views · ');
}

const when = (iso: string) => new Date(iso).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }) + ' UTC';

function Tile({ label, value, note }: { label: string; value: number; note: string }) {
  return (
    <Card className="gap-1 px-(--card-spacing) py-4">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="text-2xl font-semibold tabular-nums">{value.toLocaleString('en')}</p>
      <p className="text-xs text-muted-foreground">{note}</p>
    </Card>
  );
}

/** Who opened this artifact and how often, last 30 days (editors and owners: src/domain/views.ts). */
export default async function ViewsPage({ params }: PageProps<'/e/[entity]/a/[artifact]/views'>) {
  const { entity, artifact } = await params;
  const base = artifactPath(entity, artifact);
  const user = await requireUser(`${base}/views`);
  const ctx = await getCtx();
  const actor = currentActor(user);
  const id = await orNotFound(artifactIdBySlug(ctx, entity, artifact));
  const { artifact: a } = await orNotFound(getArtifact(ctx, actor, { artifactId: id }));
  const s = await orNotFound(viewStats(ctx, actor, id));
  return (
    <Page>
      <PageHeader crumbs={[{ href: base, label: a.title }, { label: 'Views' }]} title="Views" description={`Each time someone opened this artifact, last ${VIEW_DAYS} days (UTC). Only editors and owners see this page.`} />
      <div className="grid gap-4 sm:grid-cols-3">
        <Tile label="Views" value={s.totals.views} note={`last ${VIEW_DAYS} days`} />
        <Tile label="People" value={s.totals.viewers} note="signed in, at least once" />
        <Tile label="Public link views" value={s.totals.publicViews} note="visitors aren't told apart" />
      </div>
      <Section title="Views per day">
        <div className="px-(--card-spacing)">
          {s.totals.views ? <ViewsChart days={s.days} /> : <Empty>No views in the last {VIEW_DAYS} days.</Empty>}
        </div>
      </Section>
      <Section title="Who viewed" flush>
        {s.people.length ? (
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr className="border-b"><th className="px-(--card-spacing) py-2 font-normal">Person</th><th className="py-2 pr-3 font-normal">Views</th><th className="py-2 pr-3 font-normal">Last version</th><th className="px-(--card-spacing) py-2 font-normal">Last opened</th></tr>
            </thead>
            <tbody>
              {s.people.map((p) => (
                <tr key={p.userId} className="border-b last:border-0">
                  <td className="px-(--card-spacing) py-2"><span className="font-medium">{p.name}</span> <span className="text-muted-foreground">{p.email}</span></td>
                  <td className="py-2 tabular-nums">{p.views}</td>
                  <td className="py-2 tabular-nums">v{p.lastVersion}</td>
                  <td className="px-(--card-spacing) py-2 text-muted-foreground">{when(p.lastAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <Empty>Nobody signed in has opened it yet.</Empty>}
      </Section>
    </Page>
  );
}
