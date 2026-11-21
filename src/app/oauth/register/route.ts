import { handleRegister, preflight } from '@/auth/oauth-http';
import { getCtx } from '@/runtime';

export async function POST(req: Request) {
  return handleRegister(await getCtx(), req);
}
export const OPTIONS = preflight;
