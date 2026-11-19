import { handleMcp } from '@/mcp/http';
import { getCtx } from '@/runtime';

// Route handlers are dynamic and run on Node by default (cacheComponents forbids segment config here).
const handler = async (req: Request) => {
  void req.url; // touch the request first: keeps this handler out of build-time prerendering (getCtx needs runtime config)
  return handleMcp(await getCtx(), req);
};
export { handler as GET, handler as POST, handler as DELETE };
