import { inChunks } from '@/db/chunks';
import { isInstanceAdmin } from './access';
import { recordAudit } from './audit';
import type { Actor, Ctx } from './ctx';
import { requireEntityAdmin } from './entities';
import { Forbidden, InvalidInput } from './errors';
import { artifactPath, folderPath, projectPath } from './locate';
import { startsWith } from '@/db/portable';

/** Action groups for the filter; an action belongs to the first group whose prefix it starts with. */
export const AUDIT_GROUPS = {
  signin: { label: 'Sign-in', prefixes: ['login.', 'identity.', 'session.', 'idp.', 'password.', 'email.'] },
  users: { label: 'Users', prefixes: ['user.', 'service_account.'] },
  tokens: { label: 'Tokens', prefixes: ['token.'] },
  sharing: { label: 'Sharing & invites', prefixes: ['share.', 'invite.'] },
  artifacts: { label: 'Artifacts', prefixes: ['artifact.'] },
  projects: { label: 'Projects & folders', prefixes: ['project.', 'folder.'] },
  comments: { label: 'Comments', prefixes: ['comment.', 'dispatch.'] },
  tags: { label: 'Tags', prefixes: ['tag.', 'tags.'] },
  entities: { label: 'Entities', prefixes: ['entity.'] },
  groups: { label: 'Groups & domains', prefixes: ['group_grant.', 'group_sync.', 'entity.domain_'] },
  system: { label: 'System', prefixes: ['gc.', 'audit.'] },
} as const;
export type AuditGroup = keyof typeof AUDIT_GROUPS;
export const isAuditGroup = (g: unknown): g is AuditGroup => typeof g === 'string' && Object.hasOwn(AUDIT_GROUPS, g);

const LABELS: Record<string, string> = {
  'login.succeeded': 'Signed in', 'login.refused': 'Sign-in refused', 'identity.linked': 'Linked a sign-in provider',
  'password.login.succeeded': 'Signed in with password', 'password.login.failed': 'Password sign-in failed', 'password.login.locked': 'Password sign-in locked',
  'password.set': 'Set a password', 'password.changed': 'Changed password', 'password.reset.requested': 'Requested password reset',
  'password.reset.completed': 'Reset password', 'email.verified': 'Verified email',
  'session.revoked_all': 'Signed out everywhere', 'idp.created': 'Added a sign-in provider', 'idp.updated': 'Changed a sign-in provider',
  'service_account.created': 'Created a service account', 'service_account.deactivated': 'Deactivated a service account', 'service_account.reactivated': 'Reactivated a service account', 'token.rotated': 'Rotated a token',
  'user.created': 'User created', 'user.deactivated': 'Deactivated user', 'user.reactivated': 'Reactivated user',
  'user.promoted_instance_admin': 'Made instance admin', 'user.tokens_forbidden': 'Turned off API tokens', 'user.tokens_allowed': 'Allowed API tokens',
  'password.login.code_required': 'Password right, asked for the two-factor code', 'password.2fa.enabled': 'Turned on two-factor', 'password.2fa.disabled': 'Turned off two-factor', 'password.2fa.recovery_regenerated': 'New two-factor recovery codes', 'password.2fa.reset_by_admin': 'Two-factor reset by an admin', 'password.2fa.passed': 'Two-factor code accepted', 'password.2fa.failed': 'Wrong two-factor code',
  'token.created': 'Created API token', 'token.revoked': 'Revoked API token', 'token.oauth_client_registered': 'Registered an MCP (OAuth) client', 'token.refresh_reused': 'Reused OAuth refresh token (sign-in revoked)',
  'share.set': 'Shared', 'share.builtin': 'Shared the User guide', 'share.removed': 'Removed access', 'share.owner_downgraded': 'Downgraded an owner',
  'invite.created': 'Invited', 'invite.accepted': 'Accepted invite', 'invite.revoked': 'Revoked invite',
  'artifact.published': 'Published artifact', 'artifact.versioned': 'Published new version', 'artifact.moved': 'Moved artifact',
  'artifact.public_link_created': 'Created public link', 'artifact.public_link_removed': 'Turned off public link',
  'artifact.deleted': 'Deleted artifact', 'artifact.restored': 'Restored artifact', 'artifact.purged': 'Purged artifact',
  'project.created': 'Created project', 'project.renamed': 'Renamed project', 'project.archived': 'Archived project', 'project.unarchived': 'Unarchived project',
  'folder.created': 'Created folder', 'folder.renamed': 'Renamed folder', 'folder.deleted': 'Deleted folder', 'folder.restored': 'Restored folder', 'folder.purged': 'Purged folder',
  'comment.created': 'Commented', 'comment.edited': 'Edited comment', 'comment.deleted': 'Deleted comment',
  'comment.resolved': 'Resolved comment', 'comment.reopened': 'Reopened comment',
  'dispatch.queued': 'Sent feedback to agent', 'dispatch.claimed': 'Agent claimed feedback',
  'dispatch.completed': 'Agent completed feedback', 'dispatch.canceled': 'Canceled agent feedback',
  'tags.set': 'Changed tags', 'tag.renamed': 'Renamed tag', 'tag.merged': 'Merged tags', 'tag.deleted': 'Deleted tag',
  'entity.created': 'Created entity', 'entity.updated': 'Changed entity settings', 'entity.public_links_set': 'Changed public link setting', 'entity.member_set': 'Set member role', 'entity.member_removed': 'Removed member',
  'group_grant.created': 'Gave a Google group access', 'group_grant.role_changed': 'Changed a group’s role', 'group_grant.deleted': 'Removed a Google group’s access',
  'group_sync.applied': 'Group sync updated access', 'group_sync.failed': 'Group sync failed',
  'entity.domain_linked': 'Linked a domain', 'entity.domain_unlinked': 'Unlinked a domain', 'entity.domain_joined': 'Joined via linked domain',
  'gc.run': 'Cleanup ran', 'audit.pruned': 'Pruned old audit events', 'audit.exported': 'Exported audit log',
};
export const actionLabel = (a: string) => LABELS[a] ?? a;

export type AuditScope = { kind: 'instance' } | { kind: 'entity'; entityId: string };
export type AuditFilter = {
  from?: string; // YYYY-MM-DD, inclusive (UTC)
  to?: string; // YYYY-MM-DD, inclusive (UTC)
  actorEmail?: string;
  group?: AuditGroup;
  entityId?: string; // instance scope only
  before?: string; // keyset cursor "<at>|<id>": rows strictly older
  limit?: number;
};
export type AuditRow = {
  id: string; at: string; action: string; label: string;
  actor: { type: 'user' | 'token' | 'system'; name: string; email: string | null };
  target: { type: string; id: string; name: string; href: string | null } | null;
  entity: { id: string; name: string } | null;
  ip: string | null; // instance scope only
  metadata: Record<string, unknown>;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const PAGE = 50;
export const EXPORT_MAX = 50_000;

/** Instance admins see everything; entity admins see their entity's events. Never through an API token. */
async function authorize(ctx: Ctx, actor: Actor, scope: AuditScope): Promise<void> {
  if (actor.tokenId) throw new Forbidden('the audit log is not available to API tokens');
  if (scope.kind === 'entity') return requireEntityAdmin(ctx, actor, scope.entityId);
  if (!(await isInstanceAdmin(ctx, actor.userId))) throw new Forbidden('only instance admins can read the audit log');
}

function query(ctx: Ctx, scope: AuditScope, f: AuditFilter) {
  let q = ctx.db.selectFrom('audit_events as ev').selectAll('ev');
  if (scope.kind === 'entity') q = q.where('ev.entity_id', '=', scope.entityId);
  else if (f.entityId) q = q.where('ev.entity_id', '=', f.entityId);
  if (f.from) {
    if (!DAY.test(f.from)) throw new InvalidInput('from must be YYYY-MM-DD', 'from');
    q = q.where('ev.at', '>=', `${f.from}T00:00:00.000Z`);
  }
  if (f.to) {
    if (!DAY.test(f.to)) throw new InvalidInput('to must be YYYY-MM-DD', 'to');
    q = q.where('ev.at', '<=', `${f.to}T23:59:59.999Z`);
  }
  if (f.group) {
    const prefixes = AUDIT_GROUPS[f.group].prefixes;
    q = q.where((eb) => eb.or(prefixes.map((p) => startsWith(eb.ref('ev.action'), p))));
  }
  const email = f.actorEmail?.trim().toLowerCase();
  if (email) {
    // Events by the user directly or through one of their API tokens.
    q = q.where((eb) => eb.or([
      eb.and([eb('ev.actor_type', '=', 'user'), eb('ev.actor_id', 'in', eb.selectFrom('users').select('id').where('email', '=', email))]),
      eb.and([eb('ev.actor_type', '=', 'token'), eb('ev.actor_id', 'in', eb.selectFrom('api_tokens as t').innerJoin('users as u', 'u.id', 't.user_id').select('t.id').where('u.email', '=', email))]),
    ]));
  }
  if (f.before) {
    const [at, id] = f.before.split('|');
    if (!at || !id) throw new InvalidInput('bad cursor', 'before');
    q = q.where((eb) => eb.or([eb('ev.at', '<', at), eb.and([eb('ev.at', '=', at), eb('ev.id', '<', id)])]));
  }
  return q.orderBy('ev.at', 'desc').orderBy('ev.id', 'desc');
}


type Raw = Awaited<ReturnType<ReturnType<typeof query>['execute']>>[number];

/** Resolve actor/target/entity names in a few batched lookups (no per-row queries). */
async function enrich(ctx: Ctx, scope: AuditScope, rows: Raw[]): Promise<AuditRow[]> {
  const ids = (pred: (r: Raw) => boolean, pick: (r: Raw) => string | null) => [...new Set(rows.filter(pred).map(pick).filter((x): x is string => !!x))];
  const tokenIds = [...ids((r) => r.actor_type === 'token', (r) => r.actor_id), ...ids((r) => r.target_type === 'token', (r) => r.target_id)];
  const tokens = await inChunks(tokenIds, (chunk) => ctx.db.selectFrom('api_tokens as t').innerJoin('users as u', 'u.id', 't.user_id')
    .select(['t.id', 't.name', 'u.email', 'u.name as userName']).where('t.id', 'in', chunk).execute());
  const userIds = [...ids((r) => r.actor_type === 'user', (r) => r.actor_id), ...ids((r) => r.target_type === 'user', (r) => r.target_id)];
  const users = await inChunks(userIds, (chunk) => ctx.db.selectFrom('users').select(['id', 'email', 'name']).where('id', 'in', chunk).execute());
  const entityIds = [...ids(() => true, (r) => r.entity_id), ...ids((r) => r.target_type === 'entity', (r) => r.target_id)];
  const entities = await inChunks(entityIds, (chunk) => ctx.db.selectFrom('entities').select(['id', 'slug', 'name']).where('id', 'in', chunk).execute());
  const artIds = ids((r) => r.target_type === 'artifact', (r) => r.target_id);
  const arts = await inChunks(artIds, (chunk) => ctx.db.selectFrom('artifacts as a').innerJoin('entities as e', 'e.id', 'a.entity_id')
    .select(['a.id', 'a.title', 'a.slug', 'a.deleted_at', 'e.slug as entitySlug']).where('a.id', 'in', chunk).execute());
  const projIds = ids((r) => r.target_type === 'project', (r) => r.target_id);
  const projs = await inChunks(projIds, (chunk) => ctx.db.selectFrom('projects as p').innerJoin('entities as e', 'e.id', 'p.entity_id')
    .select(['p.id', 'p.name', 'p.slug', 'e.slug as entitySlug']).where('p.id', 'in', chunk).execute());
  const folderIds = ids((r) => r.target_type === 'folder', (r) => r.target_id);
  const folders = await inChunks(folderIds, (chunk) => ctx.db.selectFrom('folders as f').innerJoin('entities as e', 'e.id', 'f.entity_id')
    .select(['f.id', 'f.name', 'f.slug', 'f.deleted_at', 'e.slug as entitySlug']).where('f.id', 'in', chunk).execute());
  const commentIds = ids((r) => r.target_type === 'comment', (r) => r.target_id);
  const comments = await inChunks(commentIds, (chunk) => ctx.db.selectFrom('comments as c').innerJoin('artifacts as a', 'a.id', 'c.artifact_id')
    .innerJoin('entities as e', 'e.id', 'a.entity_id')
    .select(['c.id', 'a.title', 'a.slug', 'a.deleted_at', 'e.slug as entitySlug']).where('c.id', 'in', chunk).execute());
  const tagIds = ids((r) => r.target_type === 'tag', (r) => r.target_id);
  const tags = await inChunks(tagIds, (chunk) => ctx.db.selectFrom('tags').select(['id', 'name']).where('id', 'in', chunk).execute());
  const idpIds = ids((r) => r.target_type === 'idp', (r) => r.target_id);
  const idps = await inChunks(idpIds, (chunk) => ctx.db.selectFrom('identity_providers').select(['id', 'name']).where('id', 'in', chunk).execute());
  const clientIds = ids((r) => r.target_type === 'oauth_client', (r) => r.target_id);
  const clients = await inChunks(clientIds, (chunk) => ctx.db.selectFrom('oauth_clients').select(['id', 'name']).where('id', 'in', chunk).execute());

  const by = <T extends { id: string }>(xs: T[]) => new Map(xs.map((x) => [x.id, x]));
  const [T, U, E, A, P, F, G, I, C, O] = [by(tokens), by(users), by(entities), by(arts), by(projs), by(folders), by(tags), by(idps), by(comments), by(clients)];
  const instance = scope.kind === 'instance';

  return rows.map((r) => {
    let actor: AuditRow['actor'];
    if (r.actor_type === 'system') actor = { type: 'system', name: 'System', email: null };
    else if (r.actor_type === 'token') {
      const t = r.actor_id ? T.get(r.actor_id) : undefined;
      actor = { type: 'token', name: t ? `${t.userName} (token “${t.name}”)` : 'Deleted token', email: t?.email ?? null };
    } else {
      const u = r.actor_id ? U.get(r.actor_id) : undefined;
      actor = { type: 'user', name: u?.name ?? 'Deleted user', email: u?.email ?? null };
    }

    let target: AuditRow['target'] = null;
    if (r.target_type && r.target_id) {
      const id = r.target_id;
      const plain = (name: string, href: string | null = null) => ({ type: r.target_type!, id, name, href });
      switch (r.target_type) {
        case 'artifact': { const a = A.get(id); target = a ? plain(a.deleted_at ? `${a.title} (deleted)` : a.title, a.deleted_at ? null : artifactPath(a.entitySlug, a.slug)) : plain('Purged artifact'); break; }
        case 'project': { const p = P.get(id); target = p ? plain(p.name, projectPath(p.entitySlug, p.slug)) : plain('Deleted project'); break; }
        case 'folder': { const f = F.get(id); target = f ? plain(f.deleted_at ? `${f.name} (deleted)` : f.name, f.deleted_at ? null : folderPath(f.entitySlug, f.slug)) : plain('Purged folder'); break; }
        case 'entity': { const e = E.get(id); target = e ? plain(e.name, `/e/${e.slug}`) : plain('Deleted entity'); break; }
        case 'user': { const u = U.get(id); target = u ? plain(u.email, instance ? `/admin/users/${u.id}` : null) : plain('Deleted user'); break; }
        case 'token': { const t = T.get(id); target = plain(t ? `“${t.name}” of ${t.email}` : 'Deleted token'); break; }
        case 'comment': { const c = C.get(id); target = c ? plain(`On “${c.title}”`, c.deleted_at ? null : artifactPath(c.entitySlug, c.slug)) : plain('Deleted comment'); break; }
        case 'tag': target = plain(G.get(id)?.name ?? 'Deleted tag'); break;
        case 'oauth_client': target = plain(O.get(id)?.name ? `MCP client “${O.get(id)!.name}”` : 'Removed MCP client'); break;
        case 'idp': target = plain(I.get(id)?.name ?? 'Deleted provider', instance ? '/admin/idps' : null); break;
        default: target = plain(r.target_type);
      }
    }
    const e = r.entity_id ? E.get(r.entity_id) : undefined;
    let metadata: Record<string, unknown> = {};
    try { metadata = JSON.parse(r.metadata) as Record<string, unknown>; } catch { /* keep {} */ }
    return {
      id: r.id, at: r.at, action: r.action, label: actionLabel(r.action), actor, target,
      entity: r.entity_id ? { id: r.entity_id, name: e?.name ?? 'Deleted entity' } : null,
      ip: instance ? r.ip : null, metadata,
    };
  });
}

/** One page, newest first. `next` is the cursor for older events, or null at the end. */
export async function listAudit(ctx: Ctx, actor: Actor, scope: AuditScope, f: AuditFilter = {}): Promise<{ rows: AuditRow[]; next: string | null }> {
  await authorize(ctx, actor, scope);
  const limit = Math.min(Math.max(f.limit ?? PAGE, 1), 200);
  const raw = await query(ctx, scope, f).limit(limit + 1).execute();
  const page = raw.slice(0, limit);
  const last = page.at(-1);
  return { rows: await enrich(ctx, scope, page), next: raw.length > limit && last ? `${last.at}|${last.id}` : null };
}

/** Spreadsheet apps execute cells starting with these; prefix with ' (OWASP CSV injection). */
const csvCell = (v: unknown) => {
  let s = v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** CSV of the filtered events (newest first, at most EXPORT_MAX). The export itself is audited. */
export async function exportAuditCsv(ctx: Ctx, actor: Actor, scope: AuditScope, f: AuditFilter = {}): Promise<{ csv: string; truncated: boolean }> {
  await authorize(ctx, actor, scope);
  const raw = await query(ctx, scope, { ...f, before: undefined }).limit(EXPORT_MAX + 1).execute();
  const truncated = raw.length > EXPORT_MAX;
  const rows = await enrich(ctx, scope, raw.slice(0, EXPORT_MAX));
  const instance = scope.kind === 'instance';
  const head = ['time', 'actor_type', 'actor', 'actor_email', 'action', 'description', 'target_type', 'target_id', 'target', 'entity', ...(instance ? ['ip'] : []), 'details'];
  const lines = [head.join(','), ...rows.map((r) => [
    r.at, r.actor.type, r.actor.name, r.actor.email, r.action, r.label, r.target?.type, r.target?.id, r.target?.name, r.entity?.name,
    ...(instance ? [r.ip] : []), Object.keys(r.metadata).length ? r.metadata : '',
  ].map(csvCell).join(','))];
  await recordAudit(ctx, {
    actor, action: 'audit.exported', entityId: scope.kind === 'entity' ? scope.entityId : undefined,
    metadata: { rows: rows.length, truncated, filter: { ...f, before: undefined } },
  });
  return { csv: `${lines.join('\r\n')}\r\n`, truncated };
}

/** Delete events older than the retention window; returns how many. Called from runGc. */
export async function pruneAudit(ctx: Ctx, now = Date.now()): Promise<number> {
  const cutoff = new Date(now - ctx.config.auditRetentionDays * 24 * 3600_000).toISOString();
  const r = await ctx.db.deleteFrom('audit_events').where('at', '<', cutoff).executeTakeFirst();
  return Number(r.numDeletedRows);
}
