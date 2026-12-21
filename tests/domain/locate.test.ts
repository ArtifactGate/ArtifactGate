import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { NotFound } from '@/domain/errors';
import { artifactIdBySlug, artifactPath, artifactPathById, projectIdBySlug, projectPath } from '@/domain/locate';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;

beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  await s.user('u');
  await s.entity('e1', 'u');
  await s.entity('e2', 'u');
  await s.project('roadmap', 'e1', 'u');
  await s.artifact('plan', 'e1', 'roadmap', 'u');
});
afterEach(() => cleanup());

describe('locate', () => {
  it('builds readable paths', () => {
    expect(projectPath('acme', 'roadmap')).toBe('/e/acme/p/roadmap');
    expect(artifactPath('acme', 'q4-plan')).toBe('/e/acme/a/q4-plan');
  });

  it('resolves slugs within their entity only', async () => {
    expect(await projectIdBySlug(ctx, 'e1', 'roadmap')).toBe('roadmap');
    expect(await artifactIdBySlug(ctx, 'e1', 'plan')).toBe('plan');
    await expect(projectIdBySlug(ctx, 'e2', 'roadmap')).rejects.toBeInstanceOf(NotFound);
    await expect(artifactIdBySlug(ctx, 'e2', 'plan')).rejects.toBeInstanceOf(NotFound);
    await expect(artifactIdBySlug(ctx, 'e1', 'nope')).rejects.toBeInstanceOf(NotFound);
  });

  it('maps an artifact id back to its path', async () => {
    expect(await artifactPathById(ctx, 'plan')).toBe('/e/e1/a/plan');
  });
});
