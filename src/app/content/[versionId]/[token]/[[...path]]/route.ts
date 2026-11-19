import { contentPathFromRoute, serveContentFile } from '@/content/serve';
import { getCtx } from '@/runtime';

// Reached only through src/proxy.ts rewriting content-host requests; the proxy 404s /content on the app host.
export async function GET(req: Request, { params }: { params: Promise<{ versionId: string; token: string; path?: string[] }> }) {
  const { versionId, token, path } = await params;
  return serveContentFile(await getCtx(), { versionId, token, path: contentPathFromRoute(path, req.url) });
}
