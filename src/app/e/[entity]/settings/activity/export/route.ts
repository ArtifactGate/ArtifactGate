import { resolveEntity } from '@/domain/entities';
import { auditCsvResponse } from '@/web/audit/audit-export';

export async function GET(req: Request, { params }: RouteContext<'/e/[entity]/settings/activity/export'>) {
  const { entity } = await params;
  return auditCsvResponse(req, `/e/${entity}/settings/activity`, async (ctx, actor) => ({ kind: 'entity', entityId: (await resolveEntity(ctx, actor, entity)).id }), entity);
}
