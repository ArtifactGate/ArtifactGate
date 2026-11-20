import Link from 'next/link';
import { artifactPath, projectPath } from '@/domain/locate';
import { KindIcon } from '@/web/kind-icon';
import { listArtifacts } from '@/domain/artifacts';
import { listEntities } from '@/domain/entities';
import { listProjects } from '@/domain/projects';
import { getCtx } from '@/runtime';
import { Empty, Page, PageHeader, Row, RowList, Section, roleBadge } from '@/web/page';
import { currentActor, fmtDate, requireUser } from '@/web/session';

export default async function Home() {
  const user = await requireUser('/');
  const ctx = await getCtx();
  const actor = currentActor(user);
  const entities = await listEntities(ctx, actor);
  const own = entities.filter((e) => e.role !== 'guest');
  const shared = await Promise.all(entities.filter((e) => e.role === 'guest').map(async (e) => ({
    entity: e,
    projects: await listProjects(ctx, actor, e.id),
    artifacts: (await listArtifacts(ctx, actor, { entityId: e.id })).filter((a) => !a.project_id),
  })));
  const sharedRows = shared.flatMap(({ entity, projects, artifacts }) => [
    ...projects.map((p) => ({ key: p.id, href: projectPath(entity.slug, p.slug), title: p.name, meta: `Project in ${entity.name}${p.archived_at ? ' · archived' : ''}`, badge: 'project' as const })),
    ...artifacts.map((a) => ({ key: a.id, href: artifactPath(entity.slug, a.slug), title: a.title, meta: `${entity.name} · updated ${fmtDate(a.updated_at)}`, badge: a.kind })),
  ]);

  return (
    <Page>
      <PageHeader title={`Welcome, ${user.name}`} description="Your entities and what others have shared with you." />

      <Section title="Your entities" flush>
        {own.length ? (
          <RowList>
            {own.map((e) => (
              <Row key={e.id}>
                <div className="grid min-w-0">
                  <Link className="truncate font-medium hover:underline" href={`/e/${e.slug}`}>{e.name}</Link>
                  <span className="font-mono text-xs text-muted-foreground">{e.slug}</span>
                </div>
                {roleBadge(e.role)}
              </Row>
            ))}
          </RowList>
        ) : (
          <Empty>
            You are not a member of any entity yet.
            {user.isInstanceAdmin && <> Create one in <Link className="underline" href="/admin">Admin</Link>.</>}
          </Empty>
        )}
      </Section>

      <Section title="Shared with me" description="Projects and artifacts from entities you're not a member of." flush>
        {sharedRows.length ? (
          <RowList>
            {sharedRows.map((r) => (
              <Row key={r.key}>
                <div className="flex min-w-0 items-start gap-3">
                  <KindIcon kind={r.badge} className="mt-0.5" />
                  <div className="grid min-w-0">
                    <Link className="truncate font-medium hover:underline" href={r.href}>{r.title}</Link>
                    <span className="text-xs text-muted-foreground">{r.meta}</span>
                  </div>
                </div>
              </Row>
            ))}
          </RowList>
        ) : (
          <Empty>Nothing has been shared with you from other entities.</Empty>
        )}
      </Section>
    </Page>
  );
}
