import Link from 'next/link';
import { DownloadIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { AUDIT_GROUPS, isAuditGroup, type AuditFilter, type AuditRow } from '@/domain/audit-log';
import { NONE } from '@/web/actions';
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
      <form method="get" action={base} className="grid gap-3 border-b px-(--card-spacing) py-3 sm:grid-cols-2 lg:grid-cols-[9rem_9rem_1fr_11rem_auto] lg:items-end" role="search">
        <Field label="From" htmlFor="audit-from"><Input id="audit-from" type="date" name="from" defaultValue={filter.from} className="h-8" /></Field>
        <Field label="To" htmlFor="audit-to"><Input id="audit-to" type="date" name="to" defaultValue={filter.to} className="h-8" /></Field>
        <Field label="Person (email)" htmlFor="audit-actor"><Input id="audit-actor" type="email" name="actor" defaultValue={filter.actorEmail} placeholder="name@company.com" className="h-8" /></Field>
        <Field label="Action" htmlFor="audit-group">
          <FormSelect id="audit-group" name="group" defaultValue={filter.group ?? NONE} options={[{ value: NONE, label: 'All actions' }, ...Object.entries(AUDIT_GROUPS).map(([k, g]) => ({ value: k, label: g.label }))]} />
        </Field>
        {instance && (
          <Field label="Entity" htmlFor="audit-entity">
            <FormSelect id="audit-entity" name="entity" defaultValue={filter.entityId ?? NONE} options={[{ value: NONE, label: 'All entities' }, ...entities.map((e) => ({ value: e.id, label: e.name }))]} />
          </Field>
        )}
        <div className="flex gap-2">
          <Button size="sm" type="submit">Filter</Button>
          {filtered && <Button variant="ghost" size="sm" asChild><Link href={base}>Clear</Link></Button>}
        </div>
      </form>

      {rows.length ? (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-(--card-spacing)">Time</TableHead>
              <TableHead>Who</TableHead>
              <TableHead>Action</TableHead>
              <TableHead>Target</TableHead>
              {instance && <TableHead>Entity</TableHead>}
              {instance && <TableHead>IP</TableHead>}
              <TableHead className="pr-(--card-spacing)">Details</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.id} className="align-top">
                <TableCell className="pl-(--card-spacing) whitespace-nowrap tabular-nums text-muted-foreground">{fmtTime(r.at)}</TableCell>
                <TableCell>
                  <div className="font-medium">{r.actor.name}</div>
                  {r.actor.email && <div className="text-muted-foreground">{r.actor.email}</div>}
                </TableCell>
                <TableCell>
                  <div>{r.label}</div>
                  <code className="font-mono text-xs text-muted-foreground">{r.action}</code>
                </TableCell>
                <TableCell className="max-w-56">
                  {r.target ? (
                    <div className="grid">
                      {r.target.href ? <Link className="truncate hover:underline" href={r.target.href}>{r.target.name}</Link> : <span className="truncate">{r.target.name}</span>}
                      <span className="text-xs text-muted-foreground">{r.target.type}</span>
                    </div>
                  ) : <span className="text-muted-foreground">-</span>}
                </TableCell>
                {instance && <TableCell className="text-muted-foreground">{r.entity?.name ?? '-'}</TableCell>}
                {instance && <TableCell className="font-mono text-xs text-muted-foreground">{r.ip ?? '-'}</TableCell>}
                <TableCell className="pr-(--card-spacing)">
                  {Object.keys(r.metadata).length ? (
                    <details>
                      <summary className="cursor-pointer text-sm text-muted-foreground">Show</summary>
                      <pre className="mt-1 max-w-xs overflow-x-auto whitespace-pre-wrap break-all rounded bg-muted p-2 font-mono text-xs">{JSON.stringify(r.metadata, null, 2)}</pre>
                    </details>
                  ) : <span className="text-muted-foreground">-</span>}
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
