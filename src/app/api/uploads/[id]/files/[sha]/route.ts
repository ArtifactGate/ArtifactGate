import { handleUploadPut } from '@/mcp/upload-http';
import { getCtx } from '@/runtime';

/** One file of a staged upload (see begin_upload). Bearer token only. */
export async function PUT(req: Request, { params }: RouteContext<'/api/uploads/[id]/files/[sha]'>) {
  const { id, sha } = await params;
  return handleUploadPut(await getCtx(), req, id, sha);
}
