import { NextResponse, type NextRequest } from 'next/server';
import { classifyHost } from '@/content/host';

const notFound = () => new NextResponse('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });

/**
 * One app, two origins. Content hosts (v-<versionId>.<CONTENT_DOMAIN>) only serve /t/<token>/<path>,
 * rewritten to the internal /content route; the app host never serves /content.
 */
export function proxy(req: NextRequest) {
  const cfg = { appUrl: process.env.APP_URL ?? 'http://localhost:3000', contentDomain: process.env.CONTENT_DOMAIN ?? 'content.localhost' };
  const host = classifyHost(cfg, req.headers.get('host') ?? '');
  const path = req.nextUrl.pathname;

  if (host.kind === 'content') {
    const m = /^\/t\/([A-Za-z0-9_-]+)\/(.*)$/.exec(path);
    if (!m) return notFound();
    const url = req.nextUrl.clone();
    url.pathname = `/content/${host.versionId}/${m[1]}/${m[2]}`;
    return NextResponse.rewrite(url);
  }
  if (path === '/content' || path.startsWith('/content/')) return notFound();
  if (path === '/healthz' || path === '/readyz') return NextResponse.next(); // probes call by IP: any Host but the content host
  if (host.kind === 'app' && path.startsWith('/_next/')) return NextResponse.next();
  if (host.kind === 'unknown' && process.env.NODE_ENV === 'production') return notFound(); // before any redirect to that Host
  // next.config sets skipTrailingSlashRedirect (content URLs need their trailing slash for relative links);
  // keep the usual canonical redirect for app pages here.
  if (path.length > 1 && path.endsWith('/')) {
    const url = new URL(req.url); // plain URL: NextURL re-applies trailing-slash formatting
    url.pathname = path.replace(/\/+$/, '');
    return NextResponse.redirect(url, 308);
  }
  // App pages are never framed (consent pages above all: clickjacking, RFC 9700 §4.16). The content host sets its own.
  const res = NextResponse.next();
  res.headers.set('x-frame-options', 'DENY');
  res.headers.set('content-security-policy', "frame-ancestors 'none'");
  // Public links: never indexed, and the token in the address never leaks through a Referer.
  if (path.startsWith('/pub/')) {
    res.headers.set('x-robots-tag', 'noindex, nofollow');
    res.headers.set('referrer-policy', 'no-referrer');
    res.headers.set('cache-control', 'no-store');
  }
  return res;
}
