import { listArtifacts, listDeletedArtifacts } from '@/domain/artifacts';
import { resolveEntity } from '@/domain/entities';
import { listProjects } from '@/domain/projects';
import { getCtx } from '@/runtime';
import { createProjectForm, restoreArtifactForm } from '@/web/actions';
import { currentActor, fmtDate, orNotFound, requireUser } from '@/web/session';
import { ActionForm } from '@/web/ui';
import Link from 'next/link';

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
    <main className="page">
      <div className="page-head">
        <div>
          <div className="crumbs"><Link href="/">Home</Link> / {e.slug}</div>
          <h1>{e.name}</h1>
        </div>
        {e.role === 'admin' && <Link className="btn" href={`/e/${e.slug}/settings`}>Entity settings</Link>}
      </div>

      <div className="grid-2">
        <section className="card" aria-labelledby="projects">
          <div className="card-head"><h2 id="projects">Projects</h2></div>
          {projects.length ? (
            <ul className="list">
              {projects.map((p) => (
                <li key={p.id}>
                  <div className="grow">
                    <Link className="title" href={`/p/${p.id}`}>{p.name}</Link>
                    <div className="meta">{p.slug} · created {fmtDate(p.created_at)}</div>
                  </div>
                  <Link className="btn btn-sm" href={`/share/project/${p.id}`}>Share</Link>
                </li>
              ))}
            </ul>
          ) : <p className="empty">No projects you can see yet.</p>}
          {e.role !== 'guest' && (
            <div className="card-foot">
              <ActionForm action={createProjectForm}>
                <input type="hidden" name="entityId" value={e.id} />
                <div className="row">
                  <label className="field">New project<input type="text" name="name" required placeholder="e.g. Design review" /></label>
                  <button className="btn btn-primary" type="submit">Create</button>
                </div>
              </ActionForm>
            </div>
          )}
        </section>

        <section className="card" aria-labelledby="loose">
          <div className="card-head">
            <h2 id="loose">Artifacts</h2>
            <p>Not in a project</p>
          </div>
          {loose.length ? (
            <ul className="list">
              {loose.map((a) => (
                <li key={a.id}>
                  <div className="grow">
                    <Link className="title" href={`/a/${a.id}`}>{a.title}</Link>
                    <div className="meta">{a.kind} · updated {fmtDate(a.updated_at)}</div>
                  </div>
                  <Link className="btn btn-sm" href={`/share/artifact/${a.id}`}>Share</Link>
                </li>
              ))}
            </ul>
          ) : <p className="empty">No loose artifacts. Agents publish here over MCP.</p>}
        </section>
      </div>

      {trash.length > 0 && (
        <section className="card" aria-labelledby="trash">
          <div className="card-head"><h2 id="trash">Recently deleted</h2><span className="meta">Restorable for 30 days</span></div>
          <ul className="list">
            {trash.map((a) => (
              <li key={a.id} className="row">
                <div>
                  <div className="title">{a.title}</div>
                  <div className="meta">{a.kind} · deleted {fmtDate(a.deleted_at)}</div>
                </div>
                <ActionForm action={restoreArtifactForm} className="inline-form">
                  <input type="hidden" name="artifactId" value={a.id} />
                  <button className="btn btn-sm" type="submit">Restore</button>
                </ActionForm>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
