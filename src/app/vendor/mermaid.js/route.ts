import { mermaidAsset } from '@/content/vendor';

/** Mermaid for Markdown artifacts, served from the app host so viewers never fetch third-party code. No cookies read or set. */
export async function GET(req: Request): Promise<Response> {
  const { bytes, hash } = await mermaidAsset();
  const current = new URL(req.url).searchParams.get('v') === hash;
  return new Response(bytes as BodyInit, {
    headers: {
      'content-type': 'text/javascript; charset=utf-8',
      'x-content-type-options': 'nosniff',
      'cache-control': current ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
    },
  });
}
