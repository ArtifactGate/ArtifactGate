import { redirect } from 'next/navigation';
import { downloadFile } from '@/content/downloads';
import { optionalUser } from '@/web/session';

/** Signed-in users download the `ag` CLI and the agent skill (linked from the built-in User guide). Session only, no API tokens. */
export async function GET(_req: Request, { params }: { params: Promise<{ file: string }> }): Promise<Response> {
  const { file } = await params;
  if (!(await optionalUser())) redirect(`/login?returnTo=${encodeURIComponent(`/downloads/${file}`)}`);
  const f = await downloadFile(file);
  if (!f) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  return new Response(f.bytes as BodyInit, {
    headers: {
      'content-type': f.contentType,
      'content-disposition': `attachment; filename="${file}"`,
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=300',
    },
  });
}
