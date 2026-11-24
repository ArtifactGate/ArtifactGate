import { handleGitExport } from '@/mcp/export-http';
import { getCtx } from '@/runtime';

/** An artifact's history as a git fast-import stream (`ag export`). Bearer token only. */
export async function GET(req: Request, { params }: RouteContext<'/api/artifacts/[id]/git-export'>) {
  const { id } = await params;
  return handleGitExport(await getCtx(), req, id);
}
