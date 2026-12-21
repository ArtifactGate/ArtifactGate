import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { deleteArtifact, publishArtifact } from '@/domain/artifacts';
import { resolveArtifactLink } from '@/domain/links';
import { parseOpenMessage } from '@/web/viewer/selection';
import { seed, testCtx } from '../helpers/seed';
import { NotFound } from '@/domain/errors';

let ctx: Ctx;
let cleanup: () => Promise<void>;
const ids: Record<string, string> = {};
const md = (title: string, projectId?: string) =>
  publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId, title, kind: 'markdown', files: [{ path: 'index.md', content: `# ${title}`, encoding: 'utf8' }] })
    .then((r) => r.artifact.id);

beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  for (const u of ['m', 'v', 'stranger']) await s.user(u);
  await s.entity('e1', 'm');
  await s.member('e1', 'm');
  await s.project('p1', 'e1', 'm');
  await s.project('p2', 'e1', 'm');
  await s.share('project', 'p1', 'm', 'owner');
  await s.share('project', 'p2', 'm', 'editor');
  await s.share('project', 'p1', 'v', 'viewer');
  ids.overview = await md('Overview', 'p1');
  ids.plan = await md('Q4 Plan', 'p1');
  ids.elsewhere = await md('Elsewhere', 'p2');
  ids.loose = await md('Loose');
});
afterEach(async () => cleanup());

const resolve = (href: string, artifactId = ids.overview, userId = 'v') => resolveArtifactLink(ctx, { userId }, { artifactId, href });

describe('resolveArtifactLink', () => {
  it('finds a sibling in the same project by slug, with or without an extension', async () => {
    for (const href of ['q4-plan.md', 'q4-plan', 'q4-plan/', 'Q4-Plan.HTML', 'notes/q4-plan.markdown', 'q4-plan.htm'])
      expect(await resolve(href)).toBe('/e/e1/a/q4-plan');
  });

  it('never resolves outside the project, from a loose artifact, for a hidden or deleted artifact, or for nonsense', async () => {
    await expect(resolve('elsewhere.md')).rejects.toThrow(/not found/);
    await expect(resolve('overview.md', ids.loose, 'm')).rejects.toThrow(/not found/);
    await expect(resolve('q4-plan.md', ids.overview, 'stranger')).rejects.toThrow(/not found/);
    await deleteArtifact(ctx, { userId: 'm' }, ids.plan);
    await expect(resolve('q4-plan.md')).rejects.toThrow(/not found/);
    for (const href of ['', '/', '..', '%E0%A4%A', 'a b.md']) await expect(resolve(href)).rejects.toThrow(/not found/);
  });
});

describe('parseOpenMessage', () => {
  it('a token narrowed to a project resolves siblings there and nothing for an artifact outside it', async () => {
    const tok = { userId: 'm', tokenId: 't', tokenScope: 'read' as const, tokenProjectId: 'p1' };
    expect(await resolveArtifactLink(ctx, tok, { artifactId: ids.overview, href: 'q4-plan.md' })).toBe('/e/e1/a/q4-plan');
    await expect(resolveArtifactLink(ctx, tok, { artifactId: ids.elsewhere, href: 'overview' })).rejects.toBeInstanceOf(NotFound);
  });

  it('accepts only a short string href', () => {
    expect(parseOpenMessage({ type: 'ag:open', href: 'q4-plan.md' })).toBe('q4-plan.md');
    expect(parseOpenMessage({ type: 'ag:open', href: '' })).toBeNull();
    expect(parseOpenMessage({ type: 'ag:open', href: 'x'.repeat(513) })).toBeNull();
    expect(parseOpenMessage({ type: 'ag:open', href: 42 })).toBeNull();
    expect(parseOpenMessage({ type: 'ag:selection', href: 'a' })).toBeNull();
    expect(parseOpenMessage(null)).toBeNull();
  });
});
