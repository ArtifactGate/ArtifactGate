import { requireRole } from './access';
import type { Actor, Ctx } from './ctx';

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
export async function listActivity(ctx: Ctx, actor: Actor, input: { artifactId: string; limit?: number }): Promise<ActivityItem[]> {
  await requireRole(ctx, actor, { type: 'artifact', id: input.artifactId }, 'viewer');
  const limit = Math.min(Math.max(input.limit ?? 200, 1), 500);
  const versions = await ctx.db.selectFrom('versions as v').innerJoin('users as u', 'u.id', 'v.created_by_user')
    .select(['v.number', 'v.message', 'v.created_at', 'v.created_by_token', 'u.name'])
    .where('v.artifact_id', '=', input.artifactId).orderBy('v.number', 'desc').limit(limit).execute();
  const comments = await ctx.db.selectFrom('comments as c').innerJoin('users as u', 'u.id', 'c.author_id')
    .leftJoin('users as r', 'r.id', 'c.resolved_by')
    .select(['c.id', 'c.parent_id', 'c.body', 'c.created_at', 'c.deleted_at', 'c.resolved_at', 'u.name', 'r.name as resolver'])
    .where('c.artifact_id', '=', input.artifactId).orderBy('c.created_at', 'desc').limit(limit).execute();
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
    if (c.resolved_at && !c.parent_id) items.push({ at: c.resolved_at, type: 'resolved', who: c.resolver ?? 'someone', commentId: c.id });
  }
  return items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, limit);
}
