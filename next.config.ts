import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  // Self-contained server for the Docker image (Dockerfile copies .next/standalone).
  output: 'standalone',
  partialPrefetching: true,
  turbopack: { root: __dirname },
  // Content-host URLs end in '/' (relative links in artifacts resolve against it); src/proxy.ts redirects app paths itself.
  skipTrailingSlashRedirect: true,
  // Every UI page is gated on the session cookie and renders per request (blocking, so auth redirects are real 307s).
  // Instant-navigation insights would flag each of them; only validate segments that opt in with `instant`.
  experimental: { instantInsights: { validationLevel: 'manual-warning' } },
};

export default nextConfig;
