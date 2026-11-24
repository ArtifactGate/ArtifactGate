import { requireRole } from './access';
import type { Actor, Ctx } from './ctx';

export const VIEW_DAYS = 30;
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * Counts one view: the content host served an artifact's entry page (the viewer or a public link opened it). Signed-in
 * viewers count per person; public-link visitors count together as `public` (no IPs are kept, so they can't be told
 * apart). Never throws: a count must not cost anyone the page.
 */
export async function recordView(ctx: Ctx, input: { artifactId: string; version: number; viewer: { userId: string } | 'public'; now?: number }): Promise<void> {
  const now = input.now ?? Date.now();
  const at = new Date(now).toISOString();
  const viewer = input.viewer === 'public' ? 'public' : `u:${input.viewer.userId}`;
  try {
    await ctx.db.insertInto('artifact_views').values({
      artifact_id: input.artifactId, day: day(now), viewer, user_id: input.viewer === 'public' ? null : input.viewer.userId,
      views: 1, last_version: input.version, last_at: at,
    }).onConflict((oc) => oc.columns(['artifact_id', 'day', 'viewer']).doUpdateSet((eb) => ({
      views: eb('artifact_views.views', '+', 1), last_version: input.version, last_at: at,
    }))).execute();
  } catch (err) {
    ctx.log.warn({ err: String(err) }, 'view not counted');
  }
}

export type ViewStats = {
  days: { day: string; views: number; viewers: number }[];
  totals: { views: number; viewers: number; publicViews: number };
  people: { userId: string; name: string; email: string; views: number; lastVersion: number; lastAt: string }[];
};

/**
 * The last 30 days of views of one artifact (editor+: who viewed is not for every viewer to see). `days` has every
 * day of the window, oldest first, zeros included; `viewers` per day are distinct people (public visitors not counted).
 */
export async function viewStats(ctx: Ctx, actor: Actor, artifactId: string, now = Date.now()): Promise<ViewStats> {
  await requireRole(ctx, actor, { type: 'artifact', id: artifactId }, 'editor');
  const from = day(now - (VIEW_DAYS - 1) * 86_400_000);
  const rows = await ctx.db.selectFrom('artifact_views as v').leftJoin('users as u', 'u.id', 'v.user_id')
    .select(['v.day', 'v.viewer', 'v.user_id', 'v.views', 'v.last_version', 'v.last_at', 'u.name', 'u.email'])
    .where('v.artifact_id', '=', artifactId).where('v.day', '>=', from).orderBy('v.day').orderBy('v.viewer').execute();

  const perDay = new Map<string, { views: number; viewers: number }>();
  for (let i = VIEW_DAYS - 1; i >= 0; i--) perDay.set(day(now - i * 86_400_000), { views: 0, viewers: 0 });
  const people = new Map<string, ViewStats['people'][number]>();
  let publicViews = 0;
  for (const r of rows) {
    const d = perDay.get(r.day);
    if (d) {
      d.views += Number(r.views);
      if (r.viewer !== 'public') d.viewers++;
    }
    if (r.viewer === 'public') { publicViews += Number(r.views); continue; }
    if (!r.user_id) continue;
    const p = people.get(r.user_id) ?? { userId: r.user_id, name: r.name ?? 'Unknown', email: r.email ?? '', views: 0, lastVersion: 0, lastAt: '' };
    p.views += Number(r.views);
    if (r.last_at > p.lastAt) { p.lastAt = r.last_at; p.lastVersion = Number(r.last_version); }
    people.set(r.user_id, p);
  }
  const days = [...perDay].map(([d, v]) => ({ day: d, ...v }));
  const list = [...people.values()].sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  return { days, totals: { views: days.reduce((n, d) => n + d.views, 0), viewers: list.length, publicViews }, people: list };
}

/** GC: view counts are kept as long as the audit log (AUDIT_RETENTION_DAYS). */
export async function pruneViews(ctx: Ctx, now = Date.now()): Promise<number> {
  const r = await ctx.db.deleteFrom('artifact_views').where('day', '<', day(now - ctx.config.auditRetentionDays * 86_400_000)).executeTakeFirst();
  return Number(r.numDeletedRows);
}
