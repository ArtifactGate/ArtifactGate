import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { publishArtifact } from '@/domain/artifacts';
import { Conflict, Forbidden, InvalidInput, NotFound } from '@/domain/errors';
import { deleteTag, listTags, mergeTags, renameTag, setTags, tagsFor } from '@/domain/tags';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
let art: string;
const A = (u: string) => ({ userId: u });
const P = (id: string) => ({ type: 'project' as const, id });

beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  for (const u of ['ea', 'ed', 'view', 'ext', 'stranger']) await s.user(u);
  await s.entity('e1', 'ea');
  await s.entity('e2', 'ea');
  await s.member('e1', 'ea', 'admin');
  await s.member('e2', 'ea', 'admin');
  for (const u of ['ed', 'view']) await s.member('e1', u);
  await s.project('p1', 'e1', 'ea');
  await s.project('p2', 'e1', 'ea');
  await s.project('px', 'e2', 'ea');
  await s.share('project', 'p1', 'ed', 'editor');
  await s.share('project', 'p1', 'view', 'viewer');
  await s.share('project', 'p1', 'ext', 'editor'); // external collaborator
  ({ artifact: { id: art } } = await publishArtifact(ctx, A('ed'), { entityId: 'e1', projectId: 'p1', title: 'Doc', kind: 'html', files: [{ path: 'index.html', content: 'x', encoding: 'utf8' }] }));
});
afterEach(async () => cleanup());

describe('setTags', () => {
  it('editor sets tags; names are trimmed, case-insensitive, deduplicated, display as first entered', async () => {
    expect(await setTags(ctx, A('ed'), { target: P('p1'), names: [' Design ', 'design', 'Q4  launch'] })).toEqual(['Design', 'Q4 launch']);
    expect(await setTags(ctx, A('ed'), { target: { type: 'artifact', id: art }, names: ['DESIGN'] })).toEqual(['Design']); // reuses existing tag
    expect((await ctx.db.selectFrom('tags').select('name').execute()).map((t) => t.name).sort()).toEqual(['Design', 'Q4 launch']);
    expect(await setTags(ctx, A('ed'), { target: P('p1'), names: [] })).toEqual([]);
  });

  it('viewer Forbidden; stranger NotFound; read token Forbidden', async () => {
    await expect(setTags(ctx, A('view'), { target: P('p1'), names: ['x'] })).rejects.toBeInstanceOf(Forbidden);
    await expect(setTags(ctx, A('stranger'), { target: P('p1'), names: ['x'] })).rejects.toBeInstanceOf(NotFound);
    await expect(setTags(ctx, { userId: 'ed', tokenId: 't', tokenScope: 'read' }, { target: P('p1'), names: ['x'] })).rejects.toBeInstanceOf(Forbidden);
  });

  it('external collaborator can apply existing tags but not create new ones (nothing created)', async () => {
    await setTags(ctx, A('ea'), { target: P('p1'), names: ['existing'] });
    expect(await setTags(ctx, A('ext'), { target: P('p1'), names: ['Existing'] })).toEqual(['existing']);
    await expect(setTags(ctx, A('ext'), { target: P('p1'), names: ['existing', 'brand-new'] })).rejects.toBeInstanceOf(Forbidden);
    expect(await ctx.db.selectFrom('tags').select('name').where('name_key', '=', 'brand-new').executeTakeFirst()).toBeUndefined();
    expect((await tagsFor(ctx, [P('p1')])).get('project:p1')).toEqual(['existing']); // unchanged after the refusal
  });

  it('validates names and count', async () => {
    await expect(setTags(ctx, A('ed'), { target: P('p1'), names: ['  '] })).rejects.toBeInstanceOf(InvalidInput);
    await expect(setTags(ctx, A('ed'), { target: P('p1'), names: ['x'.repeat(41)] })).rejects.toBeInstanceOf(InvalidInput);
    await expect(setTags(ctx, A('ed'), { target: P('p1'), names: Array.from({ length: 21 }, (_, i) => `t${i}`) })).rejects.toBeInstanceOf(InvalidInput);
  });

  it('tags are entity-scoped', async () => {
    await setTags(ctx, A('ea'), { target: P('p1'), names: ['shared-name'] });
    await setTags(ctx, A('ea'), { target: P('px'), names: ['shared-name'] });
    expect(await ctx.db.selectFrom('tags').select('entity_id').where('name_key', '=', 'shared-name').execute()).toHaveLength(2);
  });
});

describe('listTags', () => {
  it('counts only items the actor can see', async () => {
    await setTags(ctx, A('ea'), { target: P('p1'), names: ['alpha'] });
    await setTags(ctx, A('ea'), { target: P('p2'), names: ['alpha', 'secret'] });
    await setTags(ctx, A('ea'), { target: { type: 'artifact', id: art }, names: ['alpha'] });
    expect(await listTags(ctx, A('ea'), 'e1')).toEqual([
      expect.objectContaining({ name: 'alpha', projectCount: 2, artifactCount: 1 }),
      expect.objectContaining({ name: 'secret', projectCount: 1, artifactCount: 0 }),
    ]);
    // ed sees only p1 (and its artifact): secret's count is 0 and it's hidden
    expect(await listTags(ctx, A('ed'), 'e1')).toEqual([expect.objectContaining({ name: 'alpha', projectCount: 1, artifactCount: 1 })]);
    await expect(listTags(ctx, A('stranger'), 'e1')).rejects.toBeInstanceOf(NotFound);
  });
});

describe('admin tag management', () => {
  const id = async (name: string) => (await ctx.db.selectFrom('tags').select('id').where('name', '=', name).executeTakeFirstOrThrow()).id;

  it('two concurrent renames to one name: one wins, the other is a Conflict (never a 500)', async () => {
    await setTags(ctx, A('ea'), { target: P('p1'), names: ['alpha', 'beta'] });
    const r = await Promise.allSettled([
      renameTag(ctx, A('ea'), { tagId: await id('alpha'), name: 'Zeta' }),
      renameTag(ctx, A('ea'), { tagId: await id('beta'), name: 'zeta' }),
    ]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    const lost = r.find((x) => x.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason).toBeInstanceOf(Conflict);
  });

  it('rename (conflict on existing name), merge (no duplicate links), delete; admin only', async () => {
    await setTags(ctx, A('ea'), { target: P('p1'), names: ['ux', 'UI'] });
    await setTags(ctx, A('ea'), { target: P('p2'), names: ['ux'] });
    await expect(renameTag(ctx, A('ed'), { tagId: await id('ux'), name: 'UX' })).rejects.toBeInstanceOf(Forbidden);
    await expect(renameTag(ctx, A('ea'), { tagId: await id('ux'), name: 'ui' })).rejects.toBeInstanceOf(Conflict);
    await renameTag(ctx, A('ea'), { tagId: await id('ux'), name: 'UX' });
    await mergeTags(ctx, A('ea'), { fromId: await id('UI'), intoId: await id('UX') }); // p1 had both
    const map = await tagsFor(ctx, [P('p1'), P('p2')]);
    expect(map.get('project:p1')).toEqual(['UX']);
    expect(map.get('project:p2')).toEqual(['UX']);
    await deleteTag(ctx, A('ea'), await id('UX'));
    expect((await tagsFor(ctx, [P('p1')])).get('project:p1') ?? []).toEqual([]);
  });

  it('merge across entities refused', async () => {
    await setTags(ctx, A('ea'), { target: P('p1'), names: ['a'] });
    await setTags(ctx, A('ea'), { target: P('px'), names: ['b'] });
    await expect(mergeTags(ctx, A('ea'), { fromId: await id('a'), intoId: await id('b') })).rejects.toBeInstanceOf(InvalidInput);
  });

  it('assertCanUseTags: external collaborator with a new tag name is refused up front; existing names pass', async () => {
    const { assertCanUseTags } = await import('@/domain/tags');
    await setTags(ctx, A('ea'), { target: P('p1'), names: ['known'] });
    await expect(assertCanUseTags(ctx, A('ext'), 'e1', ['Known'])).resolves.toBeUndefined();
    await expect(assertCanUseTags(ctx, A('ext'), 'e1', ['known', 'fresh'])).rejects.toBeInstanceOf(Forbidden);
    await expect(assertCanUseTags(ctx, A('ed'), 'e1', ['fresh'])).resolves.toBeUndefined();
  });

  it('audit: for an external collaborator a tag used only where they cannot see is the same as no tag (no name oracle)', async () => {
    const { assertCanUseTags } = await import('@/domain/tags');
    await setTags(ctx, A('ea'), { target: P('p2'), names: ['secret-launch'] });
    const err = async (f: Promise<unknown>) => f.then(() => 'ok', (e: Error) => `${e.constructor.name}: ${e.message}`);
    const hidden = await err(assertCanUseTags(ctx, A('ext'), 'e1', ['secret-launch']));
    expect(hidden).toBe(await err(assertCanUseTags(ctx, A('ext'), 'e1', ['never-made'])));
    expect(hidden).toMatch(/^Forbidden/);
    expect(await err(setTags(ctx, A('ext'), { target: P('p1'), names: ['secret-launch'] }))).toBe(hidden);
  });
});

