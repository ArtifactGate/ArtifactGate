import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { SYSTEM } from '@/domain/ctx';
import { recordAudit } from '@/domain/audit';
import { exportAuditCsv, listAudit, pruneAudit } from '@/domain/audit-log';
import { Forbidden, NotFound } from '@/domain/errors';
import { createApiToken } from '@/auth/tokens';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
const root = { userId: 'root' };
const boss = { userId: 'boss' }; // admin of e1
const pleb = { userId: 'pleb' }; // member of e1

/** Insert an event at a fixed time (recordAudit stamps "now"). */
const at = async (iso: string, e: Parameters<typeof recordAudit>[1]) => {
  await recordAudit(ctx, e);
  const last = await ctx.db.selectFrom('audit_events').select('id').orderBy('at', 'desc').limit(1).executeTakeFirstOrThrow();
  await ctx.db.updateTable('audit_events').set({ at: iso }).where('id', '=', last.id).execute();
};

beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx({ auditRetentionDays: 30 }));
  const s = seed(ctx.db);
  await s.user('root', { admin: true });
  await s.user('boss');
  await s.user('pleb');
  await s.entity('e1', 'root');
  await s.entity('e2', 'root');
  await s.member('e1', 'boss', 'admin');
  await s.member('e1', 'pleb');
  await s.project('proj', 'e1', 'boss');
  await s.artifact('art', 'e1', 'proj', 'boss');
  await ctx.db.deleteFrom('audit_events').execute();
  await at('2026-11-01T10:00:00.000Z', { actor: boss, action: 'artifact.published', targetType: 'artifact', targetId: 'art', entityId: 'e1' });
  await at('2026-11-02T10:00:00.000Z', { actor: { ...pleb, ip: '10.0.0.9' }, action: 'comment.created', targetType: 'comment', targetId: 'c1', entityId: 'e1' });
  await at('2026-11-03T10:00:00.000Z', { actor: root, action: 'entity.created', targetType: 'entity', targetId: 'e2', entityId: 'e2' });
  await at('2026-11-04T10:00:00.000Z', { actor: root, action: 'user.deactivated', targetType: 'user', targetId: 'pleb' });
});
afterEach(() => cleanup());

const actions = (rows: { action: string }[]) => rows.map((r) => r.action);

describe('audit log', () => {
  it('instance admins see everything, newest first, with names resolved', async () => {
    const { rows } = await listAudit(ctx, root, { kind: 'instance' });
    expect(actions(rows)).toEqual(['user.deactivated', 'entity.created', 'comment.created', 'artifact.published']);
    const pub = rows.find((r) => r.action === 'artifact.published')!;
    expect(pub).toMatchObject({ label: 'Published artifact', actor: { type: 'user', email: 'boss@x.com' }, target: { name: 'art', href: '/e/e1/a/art' }, entity: { name: 'e1' } });
    expect(rows.find((r) => r.action === 'comment.created')!.ip).toBe('10.0.0.9');
    expect(rows[0].target).toMatchObject({ name: 'pleb@x.com', href: '/admin/users/pleb' });
  });

  it('entity admins see only their entity, without IPs or admin links', async () => {
    const { rows } = await listAudit(ctx, boss, { kind: 'entity', entityId: 'e1' });
    expect(actions(rows)).toEqual(['comment.created', 'artifact.published']);
    expect(rows.every((r) => r.ip === null)).toBe(true);
  });

  it('refuses non-admins, other entities and API tokens', async () => {
    await expect(listAudit(ctx, pleb, { kind: 'entity', entityId: 'e1' })).rejects.toBeInstanceOf(Forbidden);
    await expect(listAudit(ctx, boss, { kind: 'entity', entityId: 'e2' })).rejects.toBeInstanceOf(NotFound);
    await expect(listAudit(ctx, boss, { kind: 'instance' })).rejects.toBeInstanceOf(Forbidden);
    await expect(listAudit(ctx, { userId: 'root', tokenId: 't' }, { kind: 'instance' })).rejects.toBeInstanceOf(Forbidden);
    await expect(exportAuditCsv(ctx, pleb, { kind: 'entity', entityId: 'e1' })).rejects.toBeInstanceOf(Forbidden);
  });

  it('filters by date range, group, entity and actor email (incl. their tokens)', async () => {
    const f = async (filter: Parameters<typeof listAudit>[3]) => actions((await listAudit(ctx, root, { kind: 'instance' }, filter)).rows);
    expect(await f({ from: '2026-11-02', to: '2026-11-03' })).toEqual(['entity.created', 'comment.created']);
    expect(await f({ group: 'comments' })).toEqual(['comment.created']);
    expect(await f({ entityId: 'e1' })).toEqual(['comment.created', 'artifact.published']);
    const { id } = await createApiToken(ctx, pleb, { name: 'cc', scope: 'write' });
    await recordAudit(ctx, { actor: { userId: 'pleb', tokenId: id }, action: 'artifact.versioned', targetType: 'artifact', targetId: 'art', entityId: 'e1' });
    // token.created and artifact.versioned can share a millisecond (id breaks the tie), so compare as a set.
    expect((await f({ actorEmail: 'PLEB@x.com' })).sort()).toEqual(['artifact.versioned', 'comment.created', 'token.created']);
    await expect(f({ from: 'yesterday' })).rejects.toThrow('YYYY-MM-DD');
  });

  it('keyset paging walks every event exactly once', async () => {
    const seen: string[] = [];
    let before: string | undefined;
    do {
      const page = await listAudit(ctx, root, { kind: 'instance' }, { limit: 3, before });
      seen.push(...page.rows.map((r) => r.id));
      before = page.next ?? undefined;
    } while (before);
    expect(seen).toHaveLength(4);
    expect(new Set(seen).size).toBe(4);
  });

  it('CSV escapes quotes/commas, neutralises formulas, and is itself audited', async () => {
    await ctx.db.updateTable('artifacts').set({ title: '=HYPERLINK("x","a,b")' }).where('id', '=', 'art').execute();
    const { csv, truncated } = await exportAuditCsv(ctx, boss, { kind: 'entity', entityId: 'e1' });
    expect(truncated).toBe(false);
    const lines = csv.trim().split('\r\n');
    expect(lines[0]).toBe('time,actor_type,actor,actor_email,action,description,target_type,target_id,target,entity,details');
    expect(csv).toContain(`"'=HYPERLINK(""x"",""a,b"")"`);
    expect(csv).not.toContain('10.0.0.9');
    expect(lines).toHaveLength(3);
    const { rows } = await listAudit(ctx, root, { kind: 'instance' }, { group: 'system' });
    expect(rows[0]).toMatchObject({ action: 'audit.exported', entity: { id: 'e1' }, metadata: { rows: 2, truncated: false } });
  });

  it('prune deletes only events past the retention window', async () => {
    const now = Date.parse('2026-12-03T12:00:00.000Z'); // 30 days back = 2026-11-03T12:00
    expect(await pruneAudit(ctx, now)).toBe(3);
    expect(actions((await listAudit(ctx, root, { kind: 'instance' })).rows)).toEqual(['user.deactivated']);
  });

  it('comment targets point at their artifact', async () => {
    const now = '2026-11-02T10:00:00.000Z';
    await ctx.db.insertInto('versions').values({ id: 'v1', artifact_id: 'art', number: 1, created_by_user: 'boss', created_by_token: null, message: null, created_at: now }).execute();
    await ctx.db.insertInto('comments').values({ id: 'c1', artifact_id: 'art', version_id: 'v1', parent_id: null, author_id: 'pleb', body: 'hi', anchor: null, resolved_at: null, resolved_by: null, edited_at: null, deleted_at: null, created_at: now }).execute();
    const { rows } = await listAudit(ctx, root, { kind: 'instance' }, { group: 'comments' });
    expect(rows[0].target).toMatchObject({ name: 'On “art”', href: '/e/e1/a/art' });
    await ctx.db.deleteFrom('comments').execute();
    expect((await listAudit(ctx, root, { kind: 'instance' }, { group: 'comments' })).rows[0].target).toMatchObject({ name: 'Deleted comment', href: null });
  });

  it('exports more distinct targets than one IN-list chunk', async () => {
    const rows = Array.from({ length: 2500 }, (_, i) => ({
      id: `bulk-${String(i).padStart(5, '0')}`, at: '2026-11-05T00:00:00.000Z', actor_type: 'user' as const, actor_id: 'boss',
      action: 'artifact.deleted', target_type: 'artifact', target_id: `gone-${i}`, entity_id: 'e1', ip: null, metadata: '{}',
    }));
    for (let i = 0; i < rows.length; i += 500) await ctx.db.insertInto('audit_events').values(rows.slice(i, i + 500)).execute();
    const { csv } = await exportAuditCsv(ctx, root, { kind: 'instance' }, { group: 'artifacts' });
    expect(csv.trim().split('\r\n')).toHaveLength(1 + 2500 + 1); // header + bulk + the seeded publish
  });

  it('labels SYSTEM events and unknown targets gracefully', async () => {
    await recordAudit(ctx, { actor: SYSTEM, action: 'artifact.purged', targetType: 'artifact', targetId: 'gone', entityId: 'e1' });
    const { rows } = await listAudit(ctx, root, { kind: 'instance' });
    expect(rows[0]).toMatchObject({ actor: { type: 'system', name: 'System' }, target: { name: 'Purged artifact', href: null } });
  });
});

describe('password audit actions', async () => {
  const { actionLabel, AUDIT_GROUPS } = await import('@/domain/audit-log');
  it.each(['password.login.succeeded', 'password.login.failed', 'password.login.locked', 'password.set', 'password.changed',
    'password.reset.requested', 'password.reset.completed', 'email.verified'])('%s has a label and is in the sign-in group', (a) => {
    expect(actionLabel(a)).not.toBe(a);
    expect(AUDIT_GROUPS.signin.prefixes.some((p) => a.startsWith(p))).toBe(true);
  });
});

describe('group audit actions', async () => {
  const { actionLabel, AUDIT_GROUPS } = await import('@/domain/audit-log');
  it.each(['group_grant.created', 'group_grant.role_changed', 'group_grant.deleted', 'group_sync.applied', 'group_sync.failed',
    'entity.domain_linked', 'entity.domain_unlinked', 'entity.domain_joined'])('%s has a label and a group', (a) => {
    expect(actionLabel(a)).not.toBe(a);
    expect(Object.values(AUDIT_GROUPS).some((g) => g.prefixes.some((p) => a.startsWith(p)))).toBe(true);
  });
  it('group_* actions are in "Groups & domains"', () => expect(AUDIT_GROUPS.groups.prefixes).toEqual(expect.arrayContaining(['group_grant.', 'group_sync.'])));
});

describe('dispatch audit actions', async () => {
  const { actionLabel, AUDIT_GROUPS } = await import('@/domain/audit-log');
  it.each(['dispatch.queued', 'dispatch.claimed', 'dispatch.completed', 'dispatch.canceled'])('%s has a label and is in comments group', (a) => {
    expect(actionLabel(a)).not.toBe(a);
    expect(AUDIT_GROUPS.comments.prefixes.some((p) => a.startsWith(p))).toBe(true);
  });
});
