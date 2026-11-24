import { requireRole } from './access';
import type { Actor, Ctx } from './ctx';
import { agentPresence, type AgentPresence } from './presence';

export type ActivityItem = {
  at: string;
  type: 'published' | 'restored' | 'commented' | 'replied' | 'resolved';
  who: string;
  /** Agent-made versions carry `viaToken` (published through an API token). */
  viaToken?: boolean;
  version?: number;
  message?: string | null;
  commentId?: string;
  /** The first words of a comment (deleted comments show none). */
  excerpt?: string;
};

const EXCERPT = 140;
const excerpt = (body: string) => (body.length > EXCERPT ? `${body.slice(0, EXCERPT - 1)}…` : body);

/**
 * What happened to one artifact, newest first: versions published or restored, comments, replies and resolutions.
 * Built from the artifact's own versions and comments (not the audit log, which is admin-only and carries IPs), so
 * anyone who can view the artifact sees the same history the viewer already shows piece by piece.
 */
/**
 * What the viewer's live poll compares: the latest version number and a stamp that changes whenever a comment is
 * added, edited, resolved or deleted. Cheap (two aggregate queries); viewer+.
 */
export async function artifactPulse(ctx: Ctx, actor: Actor, artifactId: string): Promise<{ version: number; comments: string; agents: AgentPresence[] }> {
  await requireRole(ctx, actor, { type: 'artifact', id: artifactId }, 'viewer');
  const v = await ctx.db.selectFrom('versions').select((eb) => eb.fn.max('number').as('n')).where('artifact_id', '=', artifactId).executeTakeFirst();
  const c = await ctx.db.selectFrom('comments').select((eb) => [
    eb.fn.countAll().as('n'), eb.fn.max('created_at').as('a'), eb.fn.max('edited_at').as('b'), eb.fn.max('resolved_at').as('r'), eb.fn.max('deleted_at').as('d'),
  ]).where('artifact_id', '=', artifactId).executeTakeFirst();
  // Reopening puts a row back exactly as it was before the resolve: every comment action is audited, so the newest
  // comment audit time of this artifact tells them apart (never shown, only compared).
  const audit = await ctx.db.selectFrom('audit_events').select((eb) => eb.fn.max('at').as('t'))
    .where('target_type', '=', 'comment')
    .where('target_id', 'in', (eb) => eb.selectFrom('comments').select('id').where('artifact_id', '=', artifactId))
    .executeTakeFirst();
  return { version: Number(v?.n ?? 0), comments: [c?.n, c?.a, c?.b, c?.r, c?.d, audit?.t].map((x) => x ?? '').join('|'), agents: await agentPresence(ctx, actor, artifactId) };
}

export async function listActivity(ctx: Ctx, actor: Actor, input: { artifactId: string; limit?: number }): Promise<ActivityItem[]> {
  await requireRole(ctx, actor, { type: 'artifact', id: input.artifactId }, 'viewer');
  const limit = Math.min(Math.max(input.limit ?? 200, 1), 500);
  const versions = await ctx.db.selectFrom('versions as v').innerJoin('users as u', 'u.id', 'v.created_by_user')
    .select(['v.number', 'v.message', 'v.created_at', 'v.created_by_token', 'u.name'])
    .where('v.artifact_id', '=', input.artifactId).orderBy('v.number', 'desc').limit(limit).execute();
  const comments = await ctx.db.selectFrom('comments as c').innerJoin('users as u', 'u.id', 'c.author_id')
    .select(['c.id', 'c.parent_id', 'c.body', 'c.created_at', 'c.deleted_at', 'u.name'])
    .where('c.artifact_id', '=', input.artifactId).orderBy('c.created_at', 'desc').limit(limit).execute();
  // Resolutions by their own time: a recent resolve of an old thread must not fall outside the newest comments.
  const resolved = await ctx.db.selectFrom('comments as c').leftJoin('users as r', 'r.id', 'c.resolved_by')
    .select(['c.id', 'c.resolved_at', 'r.name as resolver'])
    .where('c.artifact_id', '=', input.artifactId).where('c.parent_id', 'is', null).where('c.resolved_at', 'is not', null)
    .orderBy('c.resolved_at', 'desc').limit(limit).execute();
  const items: ActivityItem[] = [];
  for (const v of versions) {
    items.push({
      at: v.created_at, type: /^Restored from v\d+$/.test(v.message ?? '') ? 'restored' : 'published', who: v.name,
      version: Number(v.number), message: v.message, ...(v.created_by_token && { viaToken: true }),
    });
  }
  for (const c of comments) {
    items.push({
      at: c.created_at, type: c.parent_id ? 'replied' : 'commented', who: c.name, commentId: c.parent_id ?? c.id,
      ...(!c.deleted_at && { excerpt: excerpt(c.body) }),
    });
  }
  for (const r of resolved) items.push({ at: r.resolved_at!, type: 'resolved', who: r.resolver ?? 'someone', commentId: r.id });
  return items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, limit);
}
