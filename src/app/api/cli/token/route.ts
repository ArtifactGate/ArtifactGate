import { clientIp } from '@/auth/client-ip';
import { exchangeCliLogin } from '@/auth/cli-login';
import { DomainError } from '@/domain/errors';
import { readCapped } from '@/lib/read-capped';
import { limitsFor, tooMany } from '@/ops/rate-limit';
import { getCtx } from '@/runtime';

const MAX_BODY = 4096;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

/** `ag login` step 3: {code, verifier} → a new API token (no cookies: the PKCE verifier is the proof). */
export async function POST(req: Request) {
  const ctx = await getCtx();
  const ip = clientIp(req.headers, ctx.config.clientIpHeader);
  const limited = ip ? await limitsFor(ctx).cliTokenPerIp.hit(ip) : { ok: true as const };
  if (!limited.ok) return tooMany(limited.retryAfterSec);
  const raw = await readCapped(req, MAX_BODY); // streamed: a chunked body is never buffered past the cap
  if (!raw) return json({ error: 'body too large' }, 413);
  const text = raw.toString('utf8');
  let body: { code?: unknown; verifier?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: 'expected a JSON body {code, verifier}' }, 400);
  }
  try {
    return json(await exchangeCliLogin(ctx, { code: body?.code, verifier: body?.verifier }));
  } catch (e) {
    if (e instanceof DomainError) return json({ error: e.message }, 400);
    throw e;
  }
}
