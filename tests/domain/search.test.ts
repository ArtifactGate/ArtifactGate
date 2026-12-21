import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deleteArtifact, publishArtifact, restoreArtifact, updateArtifact } from '@/domain/artifacts';
import type { Ctx } from '@/domain/ctx';
import { createEntity, addEntityMember } from '@/domain/entities';
import { createProject } from '@/domain/projects';
import { asciiRun, omniSearch, rankTitleMatch } from '@/domain/search';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
const A = (u: string) => ({ userId: u });
const md = (content: string) => [{ path: 'index.md', content, encoding: 'utf8' as const }];
const html = (content: string, extra: { path: string; content: string; encoding: 'utf8' }[] = []) => [
  { path: 'index.html', content, encoding: 'utf8' as const },
  ...extra,
];

beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  await s.user('root', { admin: true });
  for (const u of ['ea', 'member', 'guest', 'stranger', 'off']) {
    await s.user(u, { status: u === 'off' ? 'deactivated' : 'active' });
  }
  const { id } = await createEntity(ctx, A('root'), { slug: 'acme', name: 'Acme Engineering' });
  await addEntityMember(ctx, A('root'), id, 'ea', 'admin');
});
afterEach(async () => cleanup());

async function entityId(slug: string) {
  return (await ctx.db.selectFrom('entities').select('id').where('slug', '=', slug).executeTakeFirstOrThrow()).id;
}

describe('rankTitleMatch', () => {
  it('assigns strict tier order 1 exact -> 2 prefix -> 3 word-prefix -> 4 substring', () => {
    expect(rankTitleMatch('Roadmap', 'roadmap')).toBe(1);
    expect(rankTitleMatch('Custom Title', 'custom-slug', 'custom-slug')).toBe(1);
    expect(rankTitleMatch('Roadmap Q4', 'roadmap')).toBe(2);
    expect(rankTitleMatch('Engineering Roadmap Review', 'road')).toBe(3);
    expect(rankTitleMatch('Microservices Guide', 'service')).toBe(4);
    expect(rankTitleMatch('Unrelated', 'missing')).toBeNull();
    expect(rankTitleMatch('Unrelated', '   ')).toBeNull();
  });
});

describe('omniSearch', () => {
  it('orders title tiers 1..4 strictly ahead of newer tier-5 content matches', async () => {
    const eid = await entityId('acme');
    await publishArtifact(ctx, A('ea'), { entityId: eid, title: 'Notes on Beacon', kind: 'markdown', files: md('General summary') });
    await publishArtifact(ctx, A('ea'), { entityId: eid, title: 'Superbeacon Spec', kind: 'markdown', files: md('Another doc') });
    await publishArtifact(ctx, A('ea'), { entityId: eid, title: 'Beacon Overview', kind: 'markdown', files: md('Overview text') });
    await publishArtifact(ctx, A('ea'), { entityId: eid, title: 'Beacon', kind: 'markdown', files: md('Short doc') });
    const p = await createProject(ctx, A('ea'), { entityId: eid, name: 'Q4 Beacon', slug: 'q4-beacon' });
    const contentOnly = await publishArtifact(ctx, A('ea'), {
      entityId: eid, projectId: p.id, title: 'Weekly Architecture Memo', kind: 'markdown',
      files: md('We rolled out the **beacon telemetry** pipeline to production clusters yesterday.'),
    });
    // Force content-only match to be strictly newest so tier priority over recency is guaranteed.
    await ctx.db.updateTable('artifacts').set({ updated_at: '2099-01-01T00:00:00.000Z' }).where('id', '=', contentOnly.artifact.id).execute();

    await ctx.db.updateTable('projects').set({ archived_at: new Date().toISOString() }).where('id', '=', p.id).execute();
    const res = await omniSearch(ctx, A('ea'), { q: 'beacon' });
    expect(res.find((r) => r.type === 'project')?.archived).toBe(true); // archived projects stay findable, flagged
    expect(res.map((r) => [r.type, r.title, r.match, r.tier])).toEqual([
      ['artifact', 'Beacon', 'title', 1],
      ['artifact', 'Beacon Overview', 'title', 2],
      ['project', 'Q4 Beacon', 'title', 3],
      ['artifact', 'Notes on Beacon', 'title', 3],
      ['artifact', 'Superbeacon Spec', 'title', 4],
      ['artifact', 'Weekly Architecture Memo', 'content', 5],
    ]);
    const contentHit = res.at(-1)!;
    expect(contentHit.snippet).toContain('beacon telemetry');
  });

  it('indexes visible HTML & Markdown prose while stripping scripts, styles, and code assets', async () => {
    const eid = await entityId('acme');
    await publishArtifact(ctx, A('ea'), {
      entityId: eid, title: 'Dashboard Frame', kind: 'html',
      files: html(
        '<!doctype html><html><head><style>.hidden_css_token{color:red}</style></head><body><h1>Revenue &amp; Growth</h1><p>Visible quarterly KPI report.</p><script>const secret_script_token = 1;</script></body></html>',
        [
          { path: 'app.js', content: 'console.log("js_asset_only_token")', encoding: 'utf8' },
          { path: 'notes.txt', content: 'Supplemental text notes mention latency budget.', encoding: 'utf8' },
        ],
      ),
    });

    expect((await omniSearch(ctx, A('ea'), { q: 'quarterly KPI' })).map((r) => r.title)).toEqual(['Dashboard Frame']);
    expect((await omniSearch(ctx, A('ea'), { q: 'Revenue & Growth' })).map((r) => r.title)).toEqual(['Dashboard Frame']);
    expect((await omniSearch(ctx, A('ea'), { q: 'latency budget' })).map((r) => r.title)).toEqual(['Dashboard Frame']);
    expect(await omniSearch(ctx, A('ea'), { q: 'secret_script_token' })).toEqual([]);
    expect(await omniSearch(ctx, A('ea'), { q: 'hidden_css_token' })).toEqual([]);
    expect(await omniSearch(ctx, A('ea'), { q: 'js_asset_only_token' })).toEqual([]);
  });

  it('re-indexes new versions cleanly, hides soft-deleted items, and supports restore & lazy backfill', async () => {
    const eid = await entityId('acme');
    const { artifact } = await publishArtifact(ctx, A('ea'), {
      entityId: eid, title: 'Living Plan', kind: 'markdown', files: md('Initial draft mentions obsidian codename.'),
    });
    expect(await omniSearch(ctx, A('ea'), { q: 'obsidian' })).toHaveLength(1);

    await updateArtifact(ctx, A('ea'), { artifactId: artifact.id, files: md('Updated version mentions emerald milestone.') });
    expect(await omniSearch(ctx, A('ea'), { q: 'obsidian' })).toEqual([]);
    expect(await omniSearch(ctx, A('ea'), { q: 'emerald' })).toHaveLength(1);

    // Simulate pre-existing artifact before search index existed -> lazy backfill finds it automatically.
    await ctx.db.deleteFrom('artifact_search').where('artifact_id', '=', artifact.id).execute();
    const afterBackfill = await omniSearch(ctx, A('ea'), { q: 'emerald' });
    expect(afterBackfill).toHaveLength(1);
    expect(afterBackfill[0].snippet).toContain('emerald milestone');

    await deleteArtifact(ctx, A('ea'), artifact.id);
    expect(await omniSearch(ctx, A('ea'), { q: 'emerald' })).toEqual([]);
    expect(await omniSearch(ctx, A('ea'), { q: 'Living Plan' })).toEqual([]);

    await restoreArtifact(ctx, A('ea'), artifact.id);
    expect(await omniSearch(ctx, A('ea'), { q: 'emerald' })).toHaveLength(1);
  });

  it('enforces entity/share/token/active-user access and literal special chars + Unicode', async () => {
    const eid = await entityId('acme');
    await seed(ctx.db).entity('other', 'root');
    const otherId = await entityId('other');
    await addEntityMember(ctx, A('root'), otherId, 'ea', 'admin');
    await addEntityMember(ctx, A('ea'), eid, 'member', 'member');

    const secretProj = await createProject(ctx, A('ea'), { entityId: eid, name: 'Secret Project' });
    await publishArtifact(ctx, A('ea'), {
      entityId: eid, projectId: secretProj.id, title: 'Hidden Plan', kind: 'markdown', files: md('Contains launch_key_100% and Übersicht\\path'),
    });
    const sharedArt = await publishArtifact(ctx, A('ea'), {
      entityId: eid, title: 'Public-to-Guest Doc', kind: 'markdown', files: md('Shared benchmark shows 100% uptime for Übersicht_node\\main'),
    });
    await publishArtifact(ctx, A('ea'), {
      entityId: otherId, title: 'Other Org Doc', kind: 'markdown', files: md('100% separate entity doc'),
    });
    await seed(ctx.db).share('artifact', sharedArt.artifact.id, 'guest', 'viewer');

    expect(await omniSearch(ctx, A('stranger'), { q: 'uptime' })).toEqual([]);
    expect(await omniSearch(ctx, A('off'), { q: 'uptime' })).toEqual([]);
    expect(await omniSearch(ctx, A('member'), { q: 'launch_key' })).toEqual([]);

    const guestHits = await omniSearch(ctx, A('guest'), { q: '100%' });
    expect(guestHits.map((r) => r.title)).toEqual(['Public-to-Guest Doc']);
    expect((await omniSearch(ctx, A('guest'), { q: 'Übersicht_node\\main' })).map((r) => r.title)).toEqual(['Public-to-Guest Doc']);
    expect((await omniSearch(ctx, A('guest'), { q: 'übersicht_node' })).map((r) => r.title)).toEqual(['Public-to-Guest Doc']);

    // Token restricted to one entity never leaks the second entity.
    const scopedHits = await omniSearch(ctx, { userId: 'ea', tokenId: 't1', tokenEntityId: eid }, { q: '100%' });
    expect(scopedHits.map((r) => r.title).sort()).toEqual(['Hidden Plan', 'Public-to-Guest Doc']);

    // Literal backslash and SQL wildcard characters must not match unrelated content.
    expect(await omniSearch(ctx, A('guest'), { q: 'does_not_exist' })).toEqual([]);
  });

  it('non-ASCII queries: ASCII run pre-filters in SQL; pure non-ASCII is read in small chunks; matches across chunks', async () => {
    expect(asciiRun('café crème')).toBe('caf');
    expect(asciiRun('übersicht_node\\main')).toBe('bersicht_node\\main');
    expect(asciiRun('日本 語')).toBeNull();
    expect(asciiRun('é x')).toBeNull(); // single letters don't narrow anything
    const eid = await entityId('acme');
    for (let i = 0; i < 120; i++) {
      const body = i === 7 ? 'Menu: CAFÉ Crème brûlée' : i === 101 ? '東京の日本語ドキュメント' : `filler ${i} café`;
      await publishArtifact(ctx, A('ea'), { entityId: eid, title: `Doc ${i}`, kind: 'markdown', files: md(body) });
    }
    expect((await omniSearch(ctx, A('ea'), { q: 'café crème' })).map((r) => r.title)).toEqual(['Doc 7']);
    expect((await omniSearch(ctx, A('ea'), { q: '日本語' })).map((r) => r.title)).toEqual(['Doc 101']);
  });
});
