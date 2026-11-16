import { listArtifacts } from '@/domain/artifacts';
import { listEntities } from '@/domain/entities';
import { listProjects } from '@/domain/projects';
import { getCtx } from '@/runtime';
import { currentActor, fmtDate, requireUser } from '@/web/session';
import Link from 'next/link';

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

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <h1>Welcome, {user.name}</h1>
          <p className="sub">Your entities and what others have shared with you.</p>
        </div>
      </div>

      <section className="card" aria-labelledby="own">
        <div className="card-head"><h2 id="own">Your entities</h2></div>
        {own.length ? (
          <ul className="list">
            {own.map((e) => (
              <li key={e.id}>
                <div className="grow">
                  <Link className="title" href={`/e/${e.slug}`}>{e.name}</Link>
                  <div className="meta">{e.slug}</div>
                </div>
                <span className={e.role === 'admin' ? 'badge badge-accent' : 'badge'}>{e.role}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="empty">You are not a member of any entity yet.{user.isInstanceAdmin && <> Create one in <Link href="/admin">Admin</Link>.</>}</p>
        )}
      </section>

      <section className="card" aria-labelledby="shared">
        <div className="card-head"><h2 id="shared">Shared with me</h2></div>
        {shared.some((s) => s.projects.length || s.artifacts.length) ? (
          <ul className="list">
            {shared.flatMap(({ entity, projects, artifacts }) => [
              ...projects.map((p) => (
                <li key={p.id}>
                  <div className="grow">
                    <Link className="title" href={`/p/${p.id}`}>{p.name}</Link>
                    <div className="meta">Project in {entity.name}</div>
                  </div>
                  <span className="badge">project</span>
                </li>
              )),
              ...artifacts.map((a) => (
                <li key={a.id}>
                  <div className="grow">
                    <Link className="title" href={`/a/${a.id}`}>{a.title}</Link>
                    <div className="meta">{entity.name} · updated {fmtDate(a.updated_at)}</div>
                  </div>
                  <span className="badge">{a.kind}</span>
                </li>
              )),
            ])}
          </ul>
        ) : (
          <p className="empty">Nothing has been shared with you from other entities.</p>
        )}
      </section>
    </main>
  );
}
