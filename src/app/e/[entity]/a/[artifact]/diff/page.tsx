import { artifactTitle } from '@/web/titles';
import Form from 'next/form';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { diffVersions, type FileDiff, type Hunk } from '@/domain/diff';
import { loadViewer } from '@/content/viewer';
import { artifactIdBySlug, artifactPath } from '@/domain/locate';
import { getCtx } from '@/runtime';
import { Empty, Page, PageHeader, Section } from '@/web/page';
import { currentActor, orNotFound, requireUser } from '@/web/session';
import { FormSelect } from '@/web/ui';
import { WatermarkLayer } from '@/web/viewer/watermark-layer';
import { cn } from '@/lib/utils';

const num = (v: unknown) => (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : undefined);
const STATUS_VARIANT: Record<FileDiff['status'], 'default' | 'secondary' | 'destructive' | 'outline'> = {
  added: 'default', removed: 'destructive', changed: 'secondary', same: 'outline', renamed: 'secondary',
};
const label = (f: FileDiff) => (f.fromPath ? `${f.fromPath} → ${f.path}` : f.path);
const kb = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`);
/** "12.3 KB · 1a2b3c4d5e6f → 12.5 KB · 6f5e4d3c2b1a" for files that get no line diff. */
const sizes = (f: FileDiff) => {
  const side = (size?: number, sha?: string) => (size === undefined ? '—' : `${kb(size)} · ${sha}`);
  return f.fromSize === undefined && f.toSize === undefined ? undefined : `${side(f.fromSize, f.fromSha)} → ${side(f.toSize, f.toSha)}`;
};

export async function generateMetadata({ params }: PageProps<'/e/[entity]/a/[artifact]/diff'>) {
  const { entity, artifact } = await params;
  return artifactTitle(entity, artifact, 'Diff · ');
}

export default async function DiffPage({ params, searchParams }: PageProps<'/e/[entity]/a/[artifact]/diff'>) {
  const { entity, artifact } = await params;
  const base = artifactPath(entity, artifact);
  const sp = await searchParams;
  const user = await requireUser(`${base}/diff`);
  const ctx = await getCtx();
  const actor = currentActor(user);
  const id = await orNotFound(artifactIdBySlug(ctx, entity, artifact));
  const v = await orNotFound(loadViewer(ctx, actor, { artifactId: id }));
  const to = num(sp.to) ?? v.version.number;
  const from = num(sp.from) ?? Math.max(1, to - 1);
  // Side by side + formatted by default; ?view=unified / ?raw=1 switch back.
  const split = sp.view !== 'unified';
  const raw = sp.raw === '1';
  const { files } = await orNotFound(diffVersions(ctx, actor, { artifactId: id, from, to, format: !raw }));
  const changed = files.filter((f) => f.status !== 'same');
  const href = (o: { split: boolean; raw: boolean }) => `${base}/diff?from=${from}&to=${to}${o.split ? '' : '&view=unified'}${o.raw ? '&raw=1' : ''}`;
  const options = v.versions.map((x) => ({ value: String(x.number), label: `v${x.number}` }));

  return (
    <Page>
      <PageHeader
        crumbs={[{ href: base, label: v.artifact.title }, { label: 'Diff' }]}
        title={`v${from} → v${to}`}
        description={`${changed.length} changed file${changed.length === 1 ? '' : 's'} · ${files.length - changed.length} unchanged`}
        actions={(
          <Form action={`${base}/diff`} className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-muted-foreground">From</span>
            <FormSelect key={`from-${from}`} name="from" defaultValue={String(from)} options={options} className="w-20" ariaLabel="From version" />
            <span className="text-sm text-muted-foreground">to</span>
            <FormSelect key={`to-${to}`} name="to" defaultValue={String(to)} options={options} className="w-20" ariaLabel="To version" />
            {!split && <input type="hidden" name="view" value="unified" />}
            {raw && <input type="hidden" name="raw" value="1" />}
            <Button variant="outline" type="submit">Compare</Button>
            <Button variant="ghost" asChild><Link href={href({ split: !split, raw })}>{split ? 'Unified' : 'Side by side'}</Link></Button>
            <Button variant="ghost" asChild><Link href={href({ split, raw: !raw })}>{raw ? 'Formatted' : 'As stored'}</Link></Button>
          </Form>
        )}
      />

      <Card className="gap-0 py-0">
        <ul className="divide-y">
          {files.map((f) => (
            <li key={f.path} className="flex items-center gap-3 px-(--card-spacing) py-2.5 text-sm">
              <Badge variant={STATUS_VARIANT[f.status]} className="w-16 justify-center">{f.status}</Badge>
              {f.status === 'same'
                ? <span className="font-mono text-muted-foreground">{f.path}</span>
                : <a className="font-mono hover:underline" href={`#f-${encodeURIComponent(f.path)}`}>{label(f)}</a>}
            </li>
          ))}
        </ul>
      </Card>

      {/* Watermark over the changed files (the entity's setting): one layer over the whole list. */}
      <div className="relative grid grid-cols-[minmax(0,1fr)] gap-6">
      {changed.map((f) => (
        <Section
          key={f.path}
          id={`f-${encodeURIComponent(f.path)}`}
          title={<span className="font-mono">{label(f)}</span>}
          description={f.formatting === 'formatted' ? 'Both versions formatted for comparison.' : f.formatting === 'unformattable' ? 'Couldn’t format this file (it doesn’t parse or is over 256 KB), so it’s compared as stored.' : sizes(f)}
          action={<Badge variant={STATUS_VARIANT[f.status]}>{f.status}</Badge>}
          flush
        >
          <FileBody f={f} split={split} />
        </Section>
      ))}
      {v.watermark && changed.length > 0 && <WatermarkLayer who={v.watermark} />}
      </div>
      {!changed.length && <Empty>These versions are identical.</Empty>}
    </Page>
  );
}

function FileBody({ f, split }: { f: FileDiff; split: boolean }) {
  if (f.kind === 'image') {
    // Plain <img>: sources are token URLs on the isolated content host; next/image would proxy them through the app.
    /* eslint-disable @next/next/no-img-element */
    return (
      <div className="grid gap-4 p-6 sm:grid-cols-2">
        {([['Before', f.fromSrc], ['After', f.toSrc]] as const).map(([label, src]) => (
          <figure key={label} className="grid gap-2 text-center">
            {src ? <img src={src} alt={`${f.path} ${label.toLowerCase()}`} referrerPolicy="no-referrer" className="mx-auto max-w-full rounded-md border bg-white" />
              : <span className="text-sm text-muted-foreground">Not in this version</span>}
            <figcaption className="text-sm text-muted-foreground">{label}</figcaption>
          </figure>
        ))}
      </div>
    );
    /* eslint-enable @next/next/no-img-element */
  }
  if (f.status === 'renamed') return <Empty>Moved without changes.</Empty>;
  if (f.kind !== 'text' || !f.hunks) {
    return (
      <Empty>
        {f.kind === 'too_large' ? 'File is too large to diff (over 1 MB). Open both versions to compare.'
          : f.kind === 'too_different' ? 'The versions differ too much for a line diff. Open both versions to compare.'
            : 'Binary file. Open both versions to compare.'}
      </Empty>
    );
  }
  if (!f.hunks.some((h) => h.type === 'add' || h.type === 'del')) return <Empty>Only whitespace or formatting changed.</Empty>;
  return split ? <SplitView hunks={f.hunks} /> : <UnifiedView hunks={f.hunks} />;
}

const SIGN = { add: '+', del: '-', ctx: ' ' } as const;
const LINE = { add: 'bg-diff-add', del: 'bg-diff-del', ctx: '' } as const;

function Skip({ count }: { count: number }) {
  return <div className="bg-muted/50 px-4 py-1 font-mono text-xs text-muted-foreground">⋯ {count} unchanged line{count === 1 ? '' : 's'}</div>;
}

function UnifiedView({ hunks }: { hunks: Hunk[] }) {
  return (
    <pre className="overflow-x-auto py-2 font-mono text-xs leading-relaxed">
      {hunks.map((h, i) => h.type === 'skip'
        ? <Skip key={i} count={h.count} />
        : h.lines.map((l, j) => <div key={`${i}-${j}`} className={cn('whitespace-pre px-4', LINE[h.type])}>{SIGN[h.type]} {l}</div>))}
    </pre>
  );
}

/** Pairs each deletion run with the following addition run so lines line up left/right. */
function SplitView({ hunks }: { hunks: Hunk[] }) {
  const rows: { l?: string; r?: string; kind: 'ctx' | 'chg' | 'skip'; count?: number }[] = [];
  for (let i = 0; i < hunks.length; i++) {
    const h = hunks[i];
    if (h.type === 'skip') rows.push({ kind: 'skip', count: h.count });
    else if (h.type === 'ctx') h.lines.forEach((l) => rows.push({ l, r: l, kind: 'ctx' }));
    else {
      const del = h.type === 'del' ? h.lines : [];
      const next = hunks[i + 1];
      const add = h.type === 'add' ? h.lines : next?.type === 'add' ? (i++, next.lines) : [];
      for (let k = 0; k < Math.max(del.length, add.length); k++) rows.push({ l: del[k], r: add[k], kind: 'chg' });
    }
  }
  const cell = 'whitespace-pre-wrap break-all px-4 py-px align-top';
  return (
    <div className="grid grid-cols-2 divide-x font-mono text-xs leading-relaxed">
      {rows.map((r, i) => r.kind === 'skip'
        ? <div key={i} className="col-span-2"><Skip count={r.count!} /></div>
        : [
          <div key={`${i}l`} className={cn(cell, r.kind === 'chg' && r.l !== undefined && 'bg-diff-del')}>{r.l ?? ''}</div>,
          <div key={`${i}r`} className={cn(cell, r.kind === 'chg' && r.r !== undefined && 'bg-diff-add')}>{r.r ?? ''}</div>,
        ])}
    </div>
  );
}
