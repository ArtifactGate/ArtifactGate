import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { publishArtifact } from '@/domain/artifacts';
import { seed, testCtx } from '../helpers/seed';

const runtime: { ctx?: Ctx } = {};
vi.mock('@/runtime', () => ({ getCtx: async () => runtime.ctx }));
vi.mock('@/web/session', () => ({
  requireUser: async () => ({ userId: 'm', email: 'm@x.com', name: 'M', isInstanceAdmin: false, sessionId: 's' }),
  currentActor: (u: { userId: string }) => ({ userId: u.userId }),
}));

let cleanup: () => Promise<void>;
beforeEach(async () => {
  let ctx: Ctx;
  ({ ctx, cleanup } = await testCtx());
  runtime.ctx = ctx;
  const s = seed(ctx.db);
  await s.user('m');
  await s.entity('acme', 'm');
  await s.member('acme', 'm', 'admin');
});
afterEach(async () => cleanup());

describe('app-host download', () => {
  it('serves the stored type as an attachment, sandboxed by CSP should a browser ever render it here', async () => {
    const ctx = runtime.ctx!;
    const { artifact } = await publishArtifact(ctx, { userId: 'm' }, { entityId: 'acme', title: 'Pic', kind: 'file', files: [{ path: 'x.svg', content: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', encoding: 'utf8' }] });
    const { GET } = await import('@/app/e/[entity]/a/[artifact]/download/route');
    const res = await GET(new Request('http://localhost:3000/e/acme/a/pic/download'), { params: Promise.resolve({ entity: 'acme', artifact: artifact.slug }) });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^image\/svg\+xml/);
    expect(res.headers.get('content-disposition')).toMatch(/^attachment;/);
    expect(res.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'");
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });
});
