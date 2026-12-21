import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { effectiveRole, requireRole } from '@/domain/access';
import { createEntity } from '@/domain/entities';
import { Forbidden, NotFound } from '@/domain/errors';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;

// Layout: entity e1 (admin ea, member m, collaborator x outside), project p1 + loose artifact l1 + artifact a1 in p1.
// entity e2 with project p2.
beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  for (const u of ['root', 'ea', 'm', 'x', 'stranger', 'gone']) await s.user(u, { admin: u === 'root', status: u === 'gone' ? 'deactivated' : 'active' });
  await s.entity('e1', 'root');
  await s.entity('e2', 'root');
  await s.member('e1', 'ea', 'admin');
  await s.member('e1', 'm');
  await s.member('e1', 'gone');
  await s.project('p1', 'e1', 'm');
  await s.project('p2', 'e2', 'root');
  await s.artifact('a1', 'e1', 'p1', 'm');
  await s.artifact('l1', 'e1', null, 'm');
  await s.share('project', 'p1', 'm', 'editor');
  await s.share('project', 'p1', 'x', 'viewer');
  await s.share('project', 'p1', 'gone', 'owner');
  await s.share('artifact', 'l1', 'm', 'owner');
});
afterEach(async () => cleanup());

const P = (id: string) => ({ type: 'project' as const, id });
const A = (id: string) => ({ type: 'artifact' as const, id });

describe('effectiveRole', () => {
  it('instance admin is owner everywhere', async () => {
    for (const t of [P('p1'), P('p2'), A('a1'), A('l1')]) expect(await effectiveRole(ctx, { userId: 'root' }, t)).toBe('owner');
  });

  it('entity admin is owner on every project and loose artifact in entity, nothing in other entity', async () => {
    expect(await effectiveRole(ctx, { userId: 'ea' }, P('p1'))).toBe('owner');
    expect(await effectiveRole(ctx, { userId: 'ea' }, A('a1'))).toBe('owner');
    expect(await effectiveRole(ctx, { userId: 'ea' }, A('l1'))).toBe('owner');
    expect(await effectiveRole(ctx, { userId: 'ea' }, P('p2'))).toBeNull();
  });

  it('project member role applies to artifacts in that project', async () => {
    expect(await effectiveRole(ctx, { userId: 'm' }, A('a1'))).toBe('editor');
  });

  it("loose artifact uses its own share list; project share list doesn't leak to it", async () => {
    expect(await effectiveRole(ctx, { userId: 'm' }, A('l1'))).toBe('owner');
    expect(await effectiveRole(ctx, { userId: 'x' }, A('l1'))).toBeNull();
  });

  it('external collaborator (not entity member) with project viewer sees project, NotFound on other projects', async () => {
    expect(await effectiveRole(ctx, { userId: 'x' }, P('p1'))).toBe('viewer');
    expect(await effectiveRole(ctx, { userId: 'x' }, A('a1'))).toBe('viewer');
    await expect(requireRole(ctx, { userId: 'x' }, P('p2'), 'viewer')).rejects.toBeInstanceOf(NotFound);
  });

  it('non-member gets NotFound, viewer asking for editor gets Forbidden', async () => {
    await expect(requireRole(ctx, { userId: 'stranger' }, A('a1'), 'viewer')).rejects.toBeInstanceOf(NotFound);
    await expect(requireRole(ctx, { userId: 'x' }, A('a1'), 'editor')).rejects.toBeInstanceOf(Forbidden);
    await expect(requireRole(ctx, { userId: 'm' }, A('missing'), 'viewer')).rejects.toBeInstanceOf(NotFound);
  });

  it('read-scoped token caps editor at viewer', async () => {
    expect(await effectiveRole(ctx, { userId: 'm', tokenId: 't', tokenScope: 'read' }, A('a1'))).toBe('viewer');
  });

  it('project-narrowed token gets null for other project', async () => {
    const actor = { userId: 'root', tokenId: 't', tokenScope: 'write' as const, tokenProjectId: 'p1' };
    expect(await effectiveRole(ctx, actor, A('a1'))).toBe('owner');
    expect(await effectiveRole(ctx, actor, P('p2'))).toBeNull();
    expect(await effectiveRole(ctx, actor, A('l1'))).toBeNull();
    const entityToken = { userId: 'root', tokenId: 't', tokenScope: 'write' as const, tokenEntityId: 'e1' };
    expect(await effectiveRole(ctx, entityToken, A('l1'))).toBe('owner');
    expect(await effectiveRole(ctx, entityToken, P('p2'))).toBeNull();
  });

  it('deactivated user gets null', async () => {
    expect(await effectiveRole(ctx, { userId: 'gone' }, P('p1'))).toBeNull();
  });
});

describe('artifact shares in projects', () => {
  // x: viewer on p1. a2 in p1. x editor on a1 only; ext (no membership) viewer on a1 only.
  beforeEach(async () => {
    const s = seed(ctx.db);
    await s.user('ext');
    await s.artifact('a2', 'e1', 'p1', 'm');
    await s.share('artifact', 'a1', 'x', 'editor');
    await s.share('artifact', 'a1', 'ext', 'viewer');
  });

  it('role is the higher of project and artifact role', async () => {
    expect(await effectiveRole(ctx, { userId: 'x' }, A('a1'))).toBe('editor');
    expect(await effectiveRole(ctx, { userId: 'x' }, A('a2'))).toBe('viewer');
  });

  it('artifact-only share reaches that artifact, not siblings or the project', async () => {
    expect(await effectiveRole(ctx, { userId: 'ext' }, A('a1'))).toBe('viewer');
    expect(await effectiveRole(ctx, { userId: 'ext' }, A('a2'))).toBeNull();
    expect(await effectiveRole(ctx, { userId: 'ext' }, P('p1'))).toBeNull();
  });

  it('token narrowing still applies to artifact shares', async () => {
    expect(await effectiveRole(ctx, { userId: 'ext', tokenProjectId: 'p1' }, A('a1'))).toBe('viewer');
    expect(await effectiveRole(ctx, { userId: 'ext', tokenProjectId: 'p2' }, A('a1'))).toBeNull();
    expect(await effectiveRole(ctx, { userId: 'x', tokenScope: 'read' }, A('a1'))).toBe('viewer');
  });
});

describe('createEntity', () => {
  it("createEntity by non-admin throws Forbidden; writes audit 'entity.created'", async () => {
    await expect(createEntity(ctx, { userId: 'm' }, { slug: 'e3', name: 'E3' })).rejects.toBeInstanceOf(Forbidden);
    const { id } = await createEntity(ctx, { userId: 'root' }, { slug: 'e3', name: 'E3' });
    const audit = await ctx.db.selectFrom('audit_events').selectAll().where('action', '=', 'entity.created').execute();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_type: 'user', actor_id: 'root', target_id: id, entity_id: id });
  });
});
