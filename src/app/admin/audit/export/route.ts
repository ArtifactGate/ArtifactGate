import { auditCsvResponse } from '@/web/audit/audit-export';

export async function GET(req: Request) {
  return auditCsvResponse(req, '/admin/audit', async () => ({ kind: 'instance' }), 'artifactgate');
}
