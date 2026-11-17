import Link from 'next/link';
import { PlusIcon, SettingsIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { listArtifacts, listDeletedArtifacts } from '@/domain/artifacts';
import { resolveEntity } from '@/domain/entities';
import { listProjects } from '@/domain/projects';
import { getCtx } from '@/runtime';
import { createProjectForm, restoreArtifactForm } from '@/web/actions';
import { Empty, Page, PageHeader, Row, RowList, Section } from '@/web/page';
import { currentActor, fmtDate, orNotFound, requireUser } from '@/web/session';
import { ActionForm } from '@/web/ui';

export default async function EntityPage({ params }: PageProps<'/e/[entity]'>) {
  const { entity: slug } = await params;
  const user = await requireUser(`/e/${slug}`);
  const ctx = await getCtx();
  const actor = currentActor(user);
  const e = await orNotFound(resolveEntity(ctx, actor, slug));
  const projects = await listProjects(ctx, actor, e.id);
  const loose = (await listArtifacts(ctx, actor, { entityId: e.id })).filter((a) => !a.project_id);
  const trash = await listDeletedArtifacts(ctx, actor, { entityId: e.id });

  return (
    <Page>
      <PageHeader
        crumbs={[{ href: '/', label: 'Home' }, { label: e.slug }]}
        title={e.name}
        actions={e.role === 'admin' && (
          <Button variant="outline" asChild><Link href={`/e/${e.slug}/settings`}><SettingsIcon />Entity settings</Link></Button>
        )}
      />

      <div className="grid items-start gap-6 md:grid-cols-2">
        <Section title="Projects" flush>
          {projects.length ? (
            <RowList>
              {projects.map((p) => (
                <Row key={p.id}>
                  <div className="grid min-w-0">
                    <Link className="truncate font-medium hover:underline" href={`/p/${p.id}`}>{p.name}</Link>
                    <span className="text-sm text-muted-foreground">{p.slug} · created {fmtDate(p.created_at)}</span>
                  </div>
                  <Button variant="outline" size="sm" asChild><Link href={`/share/project/${p.id}`}>Share</Link></Button>
                </Row>
              ))}
            </RowList>
          ) : <Empty>No projects you can see yet.</Empty>}
          {e.role !== 'guest' && (
            <div className="border-t px-(--card-spacing) py-4">
              <ActionForm action={createProjectForm} className="flex gap-2">
                <input type="hidden" name="entityId" value={e.id} />
                <Input name="name" required placeholder="New project name" aria-label="New project name" />
                <Button type="submit"><PlusIcon />Create</Button>
              </ActionForm>
            </div>
          )}
        </Section>

        <Section title="Artifacts" description="Entity-level artifacts, not in a project." flush>
          {loose.length ? (
            <RowList>
              {loose.map((a) => (
                <Row key={a.id}>
                  <div className="grid min-w-0">
                    <Link className="truncate font-medium hover:underline" href={`/a/${a.id}`}>{a.title}</Link>
                    <span className="flex items-center gap-2 text-sm text-muted-foreground">
                      <Badge variant="outline">{a.kind}</Badge> updated {fmtDate(a.updated_at)}
                    </span>
                  </div>
                  <Button variant="outline" size="sm" asChild><Link href={`/share/artifact/${a.id}`}>Share</Link></Button>
                </Row>
              ))}
            </RowList>
          ) : <Empty>No entity-level artifacts. Agents publish here over MCP.</Empty>}
        </Section>
      </div>

      {trash.length > 0 && (
        <Section title="Recently deleted" description="Restorable for 30 days, then removed for good." flush>
          <RowList>
            {trash.map((a) => (
              <Row key={a.id}>
                <div className="grid min-w-0">
                  <span className="truncate font-medium">{a.title}</span>
                  <span className="text-sm text-muted-foreground">{a.kind} · deleted {fmtDate(a.deleted_at)}</span>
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
