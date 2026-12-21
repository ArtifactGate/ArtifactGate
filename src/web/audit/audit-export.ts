import { exportAuditCsv, type AuditScope } from '@/domain/audit-log';
import { DomainError } from '@/domain/errors';
import { getCtx } from '@/runtime';
import { auditFilterFrom } from '@/web/audit/audit-view';
import { currentActor, requireUser } from '@/web/session';

/** GET handler body for a CSV export; `scope` resolves after sign-in so signed-out callers learn nothing. */
export async function auditCsvResponse(req: Request, returnTo: string, scope: (ctx: Awaited<ReturnType<typeof getCtx>>, actor: ReturnType<typeof currentActor>) => Promise<AuditScope>, name: string): Promise<Response> {
  const user = await requireUser(returnTo);
  const ctx = await getCtx();
  const actor = currentActor(user);
  const sp = Object.fromEntries(new URL(req.url).searchParams);
  try {
    const s = await scope(ctx, actor);
    const { csv } = await exportAuditCsv(ctx, actor, s, { ...auditFilterFrom(sp, s.kind === 'instance'), before: undefined });
    return new Response(csv, {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="${name}-audit-${new Date().toISOString().slice(0, 10)}.csv"`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (e) {
    if (e instanceof DomainError) return new Response('Not found', { status: 404 });
    throw e;
  }
}
