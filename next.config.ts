import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  // Self-contained server for the Docker image (Dockerfile copies .next/standalone).
  output: 'standalone',
  // The only next/image is an SVG logo, which Next never optimizes: no image optimizer, so sharp/libvips stay out.
  images: { unoptimized: true },
  // Kept out of the standalone trace (Dockerfile): sharp is unused; mermaid's bundle is copied to a fixed path.
  // Keys: '*' matches the shared next-server trace, '/**' every route.
  outputFileTracingExcludes: Object.fromEntries(['*', '/**'].map((k) => [k, [
    'node_modules/.pnpm/sharp@*/**',
    'node_modules/.pnpm/@img+*/**',
    'node_modules/.pnpm/mermaid@*/**',
  ]])),
  partialPrefetching: true,
  turbopack: { root: __dirname },
  // Content-host URLs end in '/' (relative links in artifacts resolve against it); src/proxy.ts redirects app paths itself.
  skipTrailingSlashRedirect: true,
  // Every UI page is gated on the session cookie and renders per request (blocking, so auth redirects are real 307s).
  // Instant-navigation insights would flag each of them; only validate segments that opt in with `instant`.
  experimental: { instantInsights: { validationLevel: 'manual-warning' } },
};

export default nextConfig;
