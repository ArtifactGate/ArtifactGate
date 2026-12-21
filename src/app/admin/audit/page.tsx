import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { listAudit } from '@/domain/audit-log';
import { listEntities } from '@/domain/entities';
import { getCtx } from '@/runtime';
import { AuditView, auditFilterFrom, auditQuery } from '@/web/audit/audit-view';
import { Page, PageHeader } from '@/web/page';
import { currentActor, requireUser } from '@/web/session';

export const metadata: Metadata = { title: 'Admin · Audit log' };

export default async function AdminAuditPage({ searchParams }: PageProps<'/admin/audit'>) {
  const filter = auditFilterFrom(await searchParams, true);
  const user = await requireUser(`/admin/audit${auditQuery(filter, filter.before)}`);
  if (!user.isInstanceAdmin) notFound();
  const ctx = await getCtx();
  const actor = currentActor(user);
  const [{ rows, next }, entities] = await Promise.all([listAudit(ctx, actor, { kind: 'instance' }, filter), listEntities(ctx, actor)]);
  return (
    <Page>
      <PageHeader crumbs={[{ href: '/admin', label: 'Admin' }, { label: 'Audit log' }]} title="Audit log" description="Every recorded action on this instance." />
      <AuditView base="/admin/audit" filter={filter} rows={rows} next={next} entities={entities} />
    </Page>
  );
}
