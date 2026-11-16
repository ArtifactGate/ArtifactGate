import { handleMcp } from '@/mcp/http';
import { getCtx } from '@/runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handler = async (req: Request) => handleMcp(await getCtx(), req);
export { handler as GET, handler as POST, handler as DELETE };
