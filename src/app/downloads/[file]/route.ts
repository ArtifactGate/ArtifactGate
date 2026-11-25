import { downloadFile } from '@/content/downloads';

/**
 * The `ag` CLI, the agent skill and the `.skill` package (linked from the built-in User guide and `capabilities`).
 * Public on purpose: plain links that `curl` and agents can fetch; the files hold no instance data or secrets.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ file: string }> }): Promise<Response> {
  const { file } = await params;
  const f = await downloadFile(file);
  if (!f) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  return new Response(f.bytes as BodyInit, {
    headers: {
      'content-type': f.contentType,
      'content-disposition': `attachment; filename="${file}"`,
      'x-content-type-options': 'nosniff',
      'cache-control': 'public, max-age=300',
    },
  });
}
