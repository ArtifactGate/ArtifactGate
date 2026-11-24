import { requireRole } from './access';
import type { Actor, Ctx } from './ctx';

/** How long an agent counts as "here" after its last call on the artifact. */
export const PRESENCE_WINDOW_MS = 15 * 60_000;
/** Writes per artifact + token are at most this often (unless the tool changes): presence is a hint, not a log. */
const WRITE_EVERY_MS = 15_000;

/** What a tool call means to someone watching the artifact. Tools not listed are "reading". */
const DOING: Record<string, string> = {
  publish_artifact: 'published', update_artifact: 'publishing a new version', restore_version: 'restoring a version',
  commit_upload: 'publishing a new version', begin_upload: 'uploading files', upload_file: 'uploading files',
  add_comment: 'commenting', reply_comment: 'replying to comments', edit_comment: 'editing a comment',
  resolve_comment: 'resolving comments', resolve_comments: 'resolving comments', delete_comment: 'deleting a comment',
  claim_dispatch: 'working on feedback', complete_dispatch: 'finished feedback', set_tags: 'tagging',
  list_comments: 'reading comments', get_comment: 'reading comments', diff_versions: 'comparing versions',
};
export const presenceDoing = (tool: string) => DOING[tool] ?? 'reading';

const recent = new WeakMap<Ctx, Map<string, { at: number; tool: string }>>();

/**
 * Notes that an agent (an API token) just used `tool` on an artifact. Called by the MCP layer after a successful call
 * that named the artifact; the caller already had access (the tool checked it). Session users are never recorded:
 * presence is about agents. Never throws (a hint must not break the tool).
 */
export async function notePresence(ctx: Ctx, actor: Actor, artifactId: string, tool: string, now = Date.now()): Promise<void> {
  if (!actor.tokenId) return;
  let m = recent.get(ctx);
  if (!m) recent.set(ctx, (m = new Map()));
  const key = `${artifactId}|${actor.tokenId}`;
  const last = m.get(key);
  if (last && last.tool === tool && now - last.at < WRITE_EVERY_MS) return;
  if (m.size > 10_000) m.clear();
  m.set(key, { at: now, tool });
  const at = new Date(now).toISOString();
  try {
    await ctx.db.insertInto('agent_presence').values({ artifact_id: artifactId, token_id: actor.tokenId, user_id: actor.userId, tool, at })
      .onConflict((oc) => oc.columns(['artifact_id', 'token_id']).doUpdateSet({ tool, at, user_id: actor.userId })).execute();
  } catch (err) {
    m.delete(key);
    ctx.log.warn({ err: String(err) }, 'presence not recorded'); // e.g. the artifact was purged meanwhile
  }
}

export type AgentPresence = { tokenId: string; agent: string; owner: string; doing: string; at: string };

/**
 * Agents seen on an artifact in the last 15 minutes, newest first (viewer+). `agent` is the token's name (agents
 * are told to name tokens after themselves; OAuth tokens read "MCP: <client>"), `owner` the person it acts for.
 */
export async function agentPresence(ctx: Ctx, actor: Actor, artifactId: string, now = Date.now()): Promise<AgentPresence[]> {
  await requireRole(ctx, actor, { type: 'artifact', id: artifactId }, 'viewer');
  const since = new Date(now - PRESENCE_WINDOW_MS).toISOString();
  const rows = await ctx.db.selectFrom('agent_presence as p')
    .innerJoin('api_tokens as t', 't.id', 'p.token_id').innerJoin('users as u', 'u.id', 'p.user_id')
    .select(['p.token_id', 'p.tool', 'p.at', 't.name', 'u.name as owner'])
    .where('p.artifact_id', '=', artifactId).where('p.at', '>=', since).where('t.revoked_at', 'is', null)
    .orderBy('p.at', 'desc').orderBy('p.token_id').limit(20).execute();
  return rows.map((r) => ({ tokenId: r.token_id, agent: r.name.replace(/^MCP: /, ''), owner: r.owner, doing: presenceDoing(r.tool), at: r.at }));
}

/** GC: presence older than a day is never shown again. */
export async function prunePresence(ctx: Ctx, now = Date.now()): Promise<number> {
  const r = await ctx.db.deleteFrom('agent_presence').where('at', '<', new Date(now - 24 * 3600_000).toISOString()).executeTakeFirst();
  return Number(r.numDeletedRows);
}

/** The artifact a tool call was about: `artifact_id` in its arguments, else in its JSON result. */
export function artifactOfCall(args: unknown, resultText: string | undefined): string | null {
  const a = (args as { artifact_id?: unknown } | null)?.artifact_id;
  if (typeof a === 'string' && a) return a;
  try {
    const r = JSON.parse(resultText ?? '');
    const id = r?.artifact_id ?? r?.dispatch?.artifactId ?? r?.dispatch?.artifact_id;
    return typeof id === 'string' && id ? id : null;
  } catch {
    return null;
  }
}
