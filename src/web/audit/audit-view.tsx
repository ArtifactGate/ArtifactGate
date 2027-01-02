import Form from 'next/form';
import Link from 'next/link';
import { DownloadIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { AUDIT_GROUPS, isAuditGroup, type AuditFilter, type AuditRow } from '@/domain/audit-log';
import { NONE } from '@/web/actions';
import { cn } from '@/lib/utils';
import { Empty, Field, Section } from '@/web/page';
import { FormSelect } from '@/web/ui';

type SP = Record<string, string | string[] | undefined>;
const one = (v: SP[string]) => (typeof v === 'string' && v.trim() && v !== NONE ? v.trim() : undefined);

/** Filter from the URL (shared by the page and its CSV export). Bad dates are dropped, not errors. */
export function auditFilterFrom(sp: SP, withEntity: boolean): AuditFilter {
  const day = (v: SP[string]) => { const d = one(v); return d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : undefined; };
  const group = one(sp.group);
  return {
    from: day(sp.from), to: day(sp.to), actorEmail: one(sp.actor)?.slice(0, 200),
    group: isAuditGroup(group) ? group : undefined,
    entityId: withEntity ? one(sp.entity) : undefined,
    before: one(sp.before),
  };
}

/** Query string for a filter (without the paging cursor unless given). */
export function auditQuery(f: AuditFilter, before?: string): string {
  const p = new URLSearchParams();
  if (f.from) p.set('from', f.from);
  if (f.to) p.set('to', f.to);
  if (f.actorEmail) p.set('actor', f.actorEmail);
  if (f.group) p.set('group', f.group);
  if (f.entityId) p.set('entity', f.entityId);
  if (before) p.set('before', before);
  const s = p.toString();
  return s ? `?${s}` : '';
}

const fmtTime = (iso: string) => `${new Date(iso).toLocaleString('en', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: 'UTC' })} UTC`;

export function AuditView({ base, filter, rows, next, entities }: {
  base: string; // page path; export lives at `${base}/export`
  filter: AuditFilter;
  rows: AuditRow[];
  next: string | null;
  entities?: { id: string; name: string }[]; // instance view: entity filter + column
}) {
  const instance = !!entities;
  const filtered = !!(filter.from || filter.to || filter.actorEmail || filter.group || filter.entityId);
  return (
    <Section
      title="Activity"
      description="Who did what, newest first. Times are UTC."
      flush
      action={<Button variant="outline" size="sm" asChild><a href={`${base}/export${auditQuery(filter)}`} download><DownloadIcon />Export CSV</a></Button>}
    >
      <Form action={base} className={cn('grid gap-3 border-b px-(--card-spacing) py-3 sm:grid-cols-2 lg:items-end', instance ? 'lg:grid-cols-[9rem_9rem_1fr_10rem_10rem_auto]' : 'lg:grid-cols-[9rem_9rem_1fr_11rem_auto]')} role="search">
        <Field label="From" htmlFor="audit-from"><Input key={`from-${filter.from ?? ''}`} id="audit-from" type="date" name="from" defaultValue={filter.from} className="h-8" /></Field>
        <Field label="To" htmlFor="audit-to"><Input key={`to-${filter.to ?? ''}`} id="audit-to" type="date" name="to" defaultValue={filter.to} className="h-8" /></Field>
        <Field label="Person (email)" htmlFor="audit-actor"><Input key={`actor-${filter.actorEmail ?? ''}`} id="audit-actor" type="email" name="actor" defaultValue={filter.actorEmail} placeholder="name@company.com" className="h-8" /></Field>
        <Field label="Action" htmlFor="audit-group">
          <FormSelect key={`group-${filter.group ?? NONE}`} id="audit-group" name="group" defaultValue={filter.group ?? NONE} options={[{ value: NONE, label: 'All actions' }, ...Object.entries(AUDIT_GROUPS).map(([k, g]) => ({ value: k, label: g.label }))]} />
        </Field>
        {instance && (
          <Field label="Entity" htmlFor="audit-entity">
            <FormSelect key={`entity-${filter.entityId ?? NONE}`} id="audit-entity" name="entity" defaultValue={filter.entityId ?? NONE} options={[{ value: NONE, label: 'All entities' }, ...entities.map((e) => ({ value: e.id, label: e.name }))]} />
          </Field>
        )}
        <div className="flex gap-2">
          <Button type="submit">Filter</Button>
          {filtered && <Button variant="ghost" asChild><Link href={base}>Clear</Link></Button>}
        </div>
      </Form>

      {rows.length ? (
        <Table className={instance ? 'sm:min-w-[64rem]' : 'sm:min-w-[52rem]'}>
          <TableHeader>
            <TableRow>
              <TableHead className="w-52">Time</TableHead>
              <TableHead className="w-44">Who</TableHead>
              <TableHead className="w-44">Action</TableHead>
              <TableHead>Target</TableHead>
              {instance && <TableHead className="w-36">Entity</TableHead>}
              {instance && <TableHead className="w-32">IP</TableHead>}
              <TableHead className="w-36">Details</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.id} className="align-top">
                <TableCell className="whitespace-nowrap font-mono text-xs tabular-nums text-muted-foreground">{fmtTime(r.at)}</TableCell>
                <TableCell>
                  <div className="truncate font-medium">{r.actor.name}</div>
                  {r.actor.email && <div className="truncate text-xs text-muted-foreground">{r.actor.email}</div>}
                </TableCell>
                <TableCell>
                  <div className="truncate">{r.label}</div>
                  <code className="block truncate font-mono text-xs text-muted-foreground">{r.action}</code>
                </TableCell>
                <TableCell>
                  {r.target ? (
                    <div className="grid min-w-0">
                      {r.target.href ? <Link className="truncate font-medium hover:underline" href={r.target.href}>{r.target.name}</Link> : <span className="truncate font-medium">{r.target.name}</span>}
                      <span className="text-xs text-muted-foreground">{r.target.type}</span>
                    </div>
                  ) : <span className="text-muted-foreground">-</span>}
                </TableCell>
                {instance && <TableCell data-label="Entity" className="truncate text-muted-foreground">{r.entity?.name ?? '-'}</TableCell>}
                {instance && <TableCell data-label="IP" className="truncate font-mono text-xs text-muted-foreground">{r.ip ?? '-'}</TableCell>}
                <TableCell>
                  {Object.keys(r.metadata).length ? (
                    <details>
                      <summary className="cursor-pointer text-xs text-muted-foreground">Show<span className="sm:sr-only"> details</span></summary>
                      <pre className="mt-1 max-w-xs overflow-x-auto whitespace-pre-wrap break-all rounded bg-muted p-2 font-mono text-xs">{JSON.stringify(r.metadata, null, 2)}</pre>
                    </details>
                  ) : <span className="text-muted-foreground max-sm:hidden">-</span>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : <Empty>{filtered ? 'No events match these filters.' : 'No events yet.'}</Empty>}

      {(next || filter.before) && (
        <div className="flex justify-between gap-2 border-t px-(--card-spacing) py-3">
          {filter.before ? <Button variant="ghost" size="sm" asChild><Link href={`${base}${auditQuery(filter)}`}>Back to newest</Link></Button> : <span />}
          {next && <Button variant="outline" size="sm" asChild><Link href={`${base}${auditQuery(filter, next)}`}>Older</Link></Button>}
        </div>
      )}
    </Section>
  );
}
