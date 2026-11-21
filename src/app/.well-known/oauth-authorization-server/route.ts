import { preflight, serverMetadataResponse } from '@/auth/oauth-http';
import { getCtx } from '@/runtime';

/** RFC 8414 authorization server metadata. */
export async function GET(req: Request) {
  void req.url; // dynamic: needs runtime config
  return serverMetadataResponse(await getCtx());
}
export const OPTIONS = preflight;
