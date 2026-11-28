import type { NextConfig } from "next";

// Read at build/start time — Next.js loads .env before evaluating next.config.ts.
// Mirror the MCP body cap formula in src/mcp/http.ts: base64 overhead (4/3) + 1 MiB envelope.
const maxUploadBytes = parseInt(process.env.MAX_UPLOAD_BYTES ?? '26214400', 10);
const proxyClientMaxBodySize = Math.ceil((maxUploadBytes * 4) / 3) + 1_048_576;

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
  experimental: {
    instantInsights: { validationLevel: 'manual-warning' },
    // Revalidated prerenders stay in memory (bounded by cacheMaxMemorySize) instead of being written under
    // .next/server: the image's app files are root-owned and the Helm chart mounts them read-only. Build-time
    // prerenders are still read from disk. e2e runs the server on a read-only tree (scripts/e2e-server.mts).
    isrFlushToDisk: false,
    // The proxy middleware runs on every request, including /api/uploads and /mcp.
    // Next.js buffers the body through the proxy with a default 10 MB cap — raise it to
    // match MAX_UPLOAD_BYTES plus the base64 overhead the MCP path adds (see formula above).
    proxyClientMaxBodySize,
  },
};

export default nextConfig;
