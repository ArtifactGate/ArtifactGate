import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { deleteArtifact, publishArtifact, updateArtifact } from '@/domain/artifacts';
import { Forbidden, NotFound } from '@/domain/errors';
import {
  createPublicLink, publicContentAllowed, publicLinkState, publicLinkTarget, PUBLIC_PRINCIPAL, removePublicLink, setPublicLinksAllowed,
} from '@/domain/public-links';
import { serveContentFile } from '@/content/serve';
import { mintContentToken } from '@/content/token';
import { scrubText } from '@/ops/telemetry';
import { seed, testCtx } from './helpers/seed';

const runtime = vi.hoisted(() => ({ ctx: undefined as unknown, ip: null as string | null }));
vi.mock('@/runtime', () => ({ getCtx: async () => runtime.ctx }));
vi.mock('next/headers', () => ({ headers: async () => new Headers(runtime.ip ? { 'x-real-ip': runtime.ip } : {}) }));
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('NEXT_NOT_FOUND'); } }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), connection: async () => {} }));

let ctx: Ctx;
let cleanup: () => Promise<void>;
let artId: string;
beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  for (const u of ['admin', 'owner', 'editor']) await s.user(u);
  await s.entity('e1', 'admin');
  await s.member('e1', 'admin', 'admin');
  await s.project('p1', 'e1', 'admin');
  await s.share('project', 'p1', 'owner', 'owner');
  await s.share('project', 'p1', 'editor', 'editor');
  artId = (await publishArtifact(ctx, { userId: 'owner' }, { entityId: 'e1', projectId: 'p1', title: 'Launch plan', kind: 'html', files: [
    { path: 'index.html', content: '<h1>v1</h1>', encoding: 'utf8' }, { path: 'data.json', content: '{}', encoding: 'utf8' },
  ] })).artifact.id;
  runtime.ctx = ctx;
});
afterEach(async () => cleanup());

const tokenOf = (url: string) => url.slice(url.lastIndexOf('/') + 1);
const owner = { userId: 'owner' };
const serve = async (versionId: string, linkId: string, path = '') =>
  serveContentFile(ctx, { versionId, token: mintContentToken(ctx.config.appSecret, { versionId, userId: `${PUBLIC_PRINCIPAL}${linkId}` }), path });

describe('public read-only links', () => {
  it('are off until an entity admin allows them; only owners create them; the URL is shown once', async () => {
    expect(await publicLinkState(ctx, owner, artId)).toEqual({ allowed: false, link: null });
    await expect(createPublicLink(ctx, owner, artId)).rejects.toThrow(/turned off for this entity/);
    await expect(setPublicLinksAllowed(ctx, owner, 'e1', true)).rejects.toBeInstanceOf(NotFound); // not an entity admin (nor member: no leak)
    await setPublicLinksAllowed(ctx, { userId: 'admin' }, 'e1', true);
    await expect(createPublicLink(ctx, { userId: 'editor' }, artId)).rejects.toBeInstanceOf(Forbidden);
    await expect(createPublicLink(ctx, { userId: 'owner', tokenId: 't', tokenScope: 'read' }, artId)).rejects.toBeInstanceOf(Forbidden);
    const { url } = await createPublicLink(ctx, owner, artId);
    expect(url).toMatch(/^http:\/\/localhost:3000\/pub\/agp_[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(await ctx.db.selectFrom('public_links').selectAll().execute())).not.toContain(tokenOf(url)); // stored hashed
    expect(await publicLinkState(ctx, owner, artId)).toEqual({ allowed: true, link: { createdAt: expect.any(String), createdBy: 'owner' } });
    expect(await publicLinkTarget(ctx, tokenOf(url))).toMatchObject({ artifactId: artId, title: 'Launch plan', kind: 'html' });
    expect(await publicLinkTarget(ctx, 'agp_nope')).toBeNull();
    const actions = (await ctx.db.selectFrom('audit_events').select('action').where('action', 'like', '%public_link%').execute()).map((r) => r.action).sort();
    expect(actions).toEqual(['artifact.public_link_created', 'entity.public_links_set']);
  });

  it('the content host serves the current version to the link only; old versions, other artifacts and removed links get 404', async () => {
    await setPublicLinksAllowed(ctx, { userId: 'admin' }, 'e1', true);
    const t = (await publicLinkTarget(ctx, tokenOf((await createPublicLink(ctx, owner, artId)).url)))!;
    expect((await serve(t.versionId, t.linkId)).status).toBe(200);
    expect(await (await serve(t.versionId, t.linkId, 'data.json')).text()).toBe('{}');
    const other = (await publishArtifact(ctx, owner, { entityId: 'e1', projectId: 'p1', title: 'Secret', kind: 'html', files: [{ path: 'index.html', content: 'x', encoding: 'utf8' }] })).version.id;
    expect((await serve(other, t.linkId)).status).toBe(404);
    const v2 = await updateArtifact(ctx, owner, { artifactId: artId, files: [{ path: 'index.html', content: '<h1>v2</h1>', encoding: 'utf8' }] });
    expect((await serve(t.versionId, t.linkId)).status).toBe(404); // v1 is no longer current
    expect(await (await serve(v2.id, t.linkId)).text()).toContain('<h1>v2</h1>');
    expect(await publicContentAllowed(ctx, 'no-such-link', v2.id)).toBe(false);
  });

  it('stops working when replaced, removed, forbidden by the entity, or the artifact is deleted', async () => {
    const admin = { userId: 'admin' };
    await setPublicLinksAllowed(ctx, admin, 'e1', true);
    const first = tokenOf((await createPublicLink(ctx, owner, artId)).url);
    const second = tokenOf((await createPublicLink(ctx, owner, artId)).url);
    expect(await publicLinkTarget(ctx, first)).toBeNull();
    expect(await publicLinkTarget(ctx, second)).not.toBeNull();
    await removePublicLink(ctx, owner, artId);
    expect(await publicLinkTarget(ctx, second)).toBeNull();

    const third = tokenOf((await createPublicLink(ctx, owner, artId)).url);
    await setPublicLinksAllowed(ctx, admin, 'e1', false);
    expect(await publicLinkTarget(ctx, third)).toBeNull();
    await setPublicLinksAllowed(ctx, admin, 'e1', true);
    expect(await publicLinkTarget(ctx, third)).toBeNull(); // forbidding deleted it: it doesn't come back
    expect(await ctx.db.selectFrom('public_links').selectAll().execute()).toEqual([]);

    const fourth = tokenOf((await createPublicLink(ctx, owner, artId)).url);
    await deleteArtifact(ctx, owner, artId);
    expect(await publicLinkTarget(ctx, fourth)).toBeNull();
    await expect(publicLinkState(ctx, { userId: 'nobody' }, artId)).rejects.toBeInstanceOf(NotFound);
  });

  it('the /pub page renders title + frame for a live link, 404 otherwise; tokens never reach telemetry', async () => {
    const { default: Page } = await import('@/app/pub/[token]/page');
    await setPublicLinksAllowed(ctx, { userId: 'admin' }, 'e1', true);
    const token = tokenOf((await createPublicLink(ctx, owner, artId)).url);
    const html = JSON.stringify(await Page({ params: Promise.resolve({ token }) } as never));
    expect(html).toContain('Launch plan');
    expect(html).toMatch(/v-[0-9a-f-]+\.content\.localhost:3000\/t\//);
    expect(html).not.toContain('/e/e1'); // no entity, project or people
    expect(html).not.toContain('owner@x.com');
    await expect(Page({ params: Promise.resolve({ token: 'agp_bad' }) } as never)).rejects.toThrow('NEXT_NOT_FOUND');
    expect(scrubText(`GET /pub/${token}`)).toBe('GET /pub/[redacted]');
  });
});
