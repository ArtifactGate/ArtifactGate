import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { listAudit } from '@/domain/audit-log';
import { resolveEntity } from '@/domain/entities';
import { getCtx } from '@/runtime';
import { AuditView, auditFilterFrom, auditQuery } from '@/web/audit/audit-view';
import { EntitySettingsTabs, Page, PageHeader } from '@/web/page';
import { currentActor, orNotFound, requireUser } from '@/web/session';

export const metadata: Metadata = { title: 'Entity activity' };

export default async function EntityActivityPage({ params, searchParams }: PageProps<'/e/[entity]/settings/activity'>) {
  const { entity: slug } = await params;
  const filter = auditFilterFrom(await searchParams, false);
  const base = `/e/${slug}/settings/activity`;
  const user = await requireUser(`${base}${auditQuery(filter, filter.before)}`);
  const ctx = await getCtx();
  const actor = currentActor(user);
  const e = await orNotFound(resolveEntity(ctx, actor, slug));
  if (e.role !== 'admin') notFound();
  const { rows, next } = await orNotFound(listAudit(ctx, actor, { kind: 'entity', entityId: e.id }, filter));
  return (
    <Page>
      <PageHeader crumbs={[{ href: '/', label: 'Home' }, { href: `/e/${e.slug}`, label: e.slug }, { label: 'Activity' }]} title={`${e.name} settings`} />
      <EntitySettingsTabs slug={e.slug} active="activity" />
      <AuditView base={base} filter={filter} rows={rows} next={next} />
    </Page>
  );
}
