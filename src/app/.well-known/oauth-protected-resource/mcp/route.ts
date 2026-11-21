import { preflight, resourceMetadataResponse } from '@/auth/oauth-http';
import { getCtx } from '@/runtime';

/** RFC 9728 protected-resource metadata for /mcp (also under the /mcp path suffix, as the MCP spec probes both). */
export async function GET(req: Request) {
  void req.url; // dynamic: needs runtime config
  return resourceMetadataResponse(await getCtx());
}
export const OPTIONS = preflight;
