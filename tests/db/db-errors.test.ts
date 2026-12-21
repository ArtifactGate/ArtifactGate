import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { isUniqueViolation, retryOnUnique } from '@/db/errors';
import { publishArtifact } from '@/domain/artifacts';
import { createProject } from '@/domain/projects';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  await s.user('u');
  await s.entity('e1', 'u');
  await s.member('e1', 'u', 'admin');
});
afterEach(async () => cleanup());

describe('unique violations', () => {
  it('are recognised on this dialect', async () => {
    const dup = ctx.db.insertInto('entities').values({ id: 'x', slug: 'e1', name: 'dup', allow_external_sharing: 1, created_at: new Date().toISOString() } as never).execute();
    const err = await dup.then(() => null, (e: unknown) => e);
    expect(isUniqueViolation(err)).toBe(true);
    expect(isUniqueViolation(new Error('boom'))).toBe(false);
  });

  it('retryOnUnique retries only unique violations, a bounded number of times', async () => {
    let n = 0;
    const unique = Object.assign(new Error('dup'), { code: '23505' });
    expect(await retryOnUnique(async () => (++n < 3 ? Promise.reject(unique) : 'ok'))).toBe('ok');
    n = 0;
    await expect(retryOnUnique(async () => { n++; throw unique; })).rejects.toBe(unique);
    expect(n).toBe(8);
    n = 0;
    await expect(retryOnUnique(async () => { n++; throw new Error('other'); })).rejects.toThrow('other');
    expect(n).toBe(1);
  });

  it('concurrent publishes and project creates with one title all succeed, with distinct slugs', async () => {
    const pubs = await Promise.all(Array.from({ length: 6 }, () =>
      publishArtifact(ctx, { userId: 'u' }, { entityId: 'e1', title: 'Same', kind: 'markdown', files: [{ path: 'index.md', content: '# x', encoding: 'utf8' }] })));
    expect(new Set(pubs.map((p) => p.artifact.slug)).size).toBe(6);
    const projects = await Promise.all(Array.from({ length: 6 }, () => createProject(ctx, { userId: 'u' }, { entityId: 'e1', name: 'Same' })));
    expect(new Set(projects.map((p) => p.slug)).size).toBe(6);
  });
});
