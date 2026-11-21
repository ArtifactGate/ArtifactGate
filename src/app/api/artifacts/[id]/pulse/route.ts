import { getSessionUser, SESSION_COOKIE } from '@/auth/sessions';
import { artifactPulse } from '@/domain/activity';
import { DomainError } from '@/domain/errors';
import { getCtx } from '@/runtime';

const json = (status: number, body: unknown) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

/**
 * The viewer's live poll: latest version + comment stamp for one artifact. Session only, viewer+. Checks the session
 * without touching it: background polling must not keep an unattended tab signed in past the idle timeout.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  void req.url; // request-time only (getCtx needs runtime config)
  const ctx = await getCtx();
  const cookie = req.headers.get('cookie')?.split(/;\s*/).find((c) => c.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length + 1);
  const user = await getSessionUser(ctx, cookie, { touch: false });
  if (!user) return json(401, { error: 'unauthorized' });
  try {
    return json(200, await artifactPulse(ctx, { userId: user.userId }, (await params).id));
  } catch (e) {
    if (e instanceof DomainError) return json(404, { error: 'not_found' }); // no access = missing
    throw e;
  }
}
