import { afterEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { getRewrittenUrl, isRewrite } from 'next/experimental/testing/server';
import { classifyHost } from '@/content/host';
import { proxy } from '@/proxy';

const cfg = { appUrl: 'http://localhost:3000', contentDomain: 'content.localhost' };
const V = '11111111-2222-3333-4444-555555555555';

describe('classifyHost', () => {
  it.each([
    ['localhost:3000', { kind: 'app' }],
    ['LOCALHOST:3000', { kind: 'app' }],
    [`v-${V}.content.localhost:3000`, { kind: 'content', versionId: V }],
    [`V-${V.toUpperCase()}.Content.Localhost`, { kind: 'content', versionId: V }],
    ['v-not-a-uuid.content.localhost:3000', { kind: 'unknown' }],
    [`x.v-${V}.content.localhost`, { kind: 'unknown' }],
    ['content.localhost:3000', { kind: 'unknown' }],
    ['evil.com', { kind: 'unknown' }],
    ['', { kind: 'unknown' }],
  ])('%s', (host, expected) => {
    expect(classifyHost(cfg, host)).toEqual(expected);
  });
});

describe('proxy', () => {
  const env = { ...process.env };
  afterEach(() => { process.env = { ...env }; });
  const req = (url: string, host: string) => new NextRequest(url, { headers: { host } });
  process.env.APP_URL = cfg.appUrl;
  process.env.CONTENT_DOMAIN = cfg.contentDomain;

  it('app pages refuse framing (clickjacking on consent pages); content responses are left to serve.ts', () => {
    const app = proxy(req('http://localhost:3000/oauth/authorize?client_id=x', 'localhost:3000'));
    expect(app.headers.get('x-frame-options')).toBe('DENY');
    expect(app.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");
    const content = proxy(req(`http://v-${V}.content.localhost:3000/t/TOK/index.html`, `v-${V}.content.localhost:3000`));
    expect(content.headers.get('x-frame-options')).toBeNull();
  });

  it('content host /t/<token>/<path> rewrites to the internal content route', () => {
    const res = proxy(req(`http://v-${V}.content.localhost:3000/t/TOK/assets/app.css`, `v-${V}.content.localhost:3000`));
    expect(isRewrite(res)).toBe(true);
    expect(new URL(getRewrittenUrl(res)!).pathname).toBe(`/content/${V}/TOK/assets/app.css`);
  });

  it('content host root /t/<token>/ rewrites without a path', () => {
    const res = proxy(req(`http://v-${V}.content.localhost:3000/t/TOK/`, `v-${V}.content.localhost:3000`));
    expect(new URL(getRewrittenUrl(res)!).pathname).toBe(`/content/${V}/TOK/`);
  });

  it.each(['/a/x', '/admin', '/mcp', '/auth/login/x', '/', '/_next/static/x.js', '/t/', '/t'])('content host %s → 404', (p) => {
    const res = proxy(req(`http://v-${V}.content.localhost:3000${p}`, `v-${V}.content.localhost:3000`));
    expect(res.status).toBe(404);
  });

  it('app host /content/... → 404', () => {
    const res = proxy(req(`http://localhost:3000/content/${V}/TOK/index.html`, 'localhost:3000'));
    expect(res.status).toBe(404);
  });

  it('app host trailing slash redirects to the canonical path (the built-in redirect is disabled so content hosts keep their slash)', () => {
    const res = proxy(req('http://localhost:3000/login/?x=1', 'localhost:3000'));
    expect(res.status).toBe(308);
    expect(res.headers.get('location')).toBe('http://localhost:3000/login?x=1');
  });

  it('app host normal path passes through', () => {
    const res = proxy(req('http://localhost:3000/login', 'localhost:3000'));
    expect(isRewrite(res)).toBe(false);
    expect(res.status).toBe(200);
  });

  it.each(['/_next/hmr', '/_next/static/chunks/app.css'])('app host %s passes through', (p) => {
    const res = proxy(req(`http://localhost:3000${p}`, 'localhost:3000'));
    expect(isRewrite(res)).toBe(false);
    expect(res.status).toBe(200);
  });

  it('unknown host with trailing slash → 404 in production (no redirect to the foreign host)', () => {
    (process.env as Record<string, string>).NODE_ENV = 'production';
    const res = proxy(req('http://evil.com/login/', 'evil.com'));
    expect(res.status).toBe(404);
  });

  it('unknown host → 404 in production', () => {
    (process.env as Record<string, string>).NODE_ENV = 'production';
    const res = proxy(req('http://evil.com/login', 'evil.com'));
    expect(res.status).toBe(404);
  });
});

describe('proxy: health probes', () => {
  const env = { ...process.env };
  afterEach(() => { process.env = { ...env }; });
  const req = (url: string, host: string) => new NextRequest(url, { headers: { host } });

  it.each(['/healthz', '/readyz'])('%s passes on any host in production (probes call by IP), but not on the content host', (p) => {
    (process.env as Record<string, string>).NODE_ENV = 'production';
    process.env.APP_URL = cfg.appUrl;
    process.env.CONTENT_DOMAIN = cfg.contentDomain;
    expect(proxy(req(`http://10.0.0.7:3000${p}`, '10.0.0.7:3000')).status).toBe(200);
    expect(proxy(req(`http://localhost:3000${p}`, 'localhost:3000')).status).toBe(200);
    expect(proxy(req(`http://v-${V}.content.localhost:3000${p}`, `v-${V}.content.localhost:3000`)).status).toBe(404);
    expect(proxy(req('http://10.0.0.7:3000/login', '10.0.0.7:3000')).status).toBe(404);
  });
});
