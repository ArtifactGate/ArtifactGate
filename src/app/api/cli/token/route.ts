import { exchangeCliLogin } from '@/auth/cli-login';
import { DomainError } from '@/domain/errors';
import { getCtx } from '@/runtime';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

/** `ag login` step 3: {code, verifier} → a new API token (no cookies: the PKCE verifier is the proof). */
export async function POST(req: Request) {
  let body: { code?: unknown; verifier?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: 'expected a JSON body {code, verifier}' }, 400);
  }
  const ctx = await getCtx();
  try {
    return json(await exchangeCliLogin(ctx, { code: body?.code, verifier: body?.verifier }));
  } catch (e) {
    if (e instanceof DomainError) return json({ error: e.message }, 400);
    throw e;
  }
}
