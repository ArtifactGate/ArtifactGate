import Link from 'next/link';
import { diffVersions, type FileDiff, type Hunk } from '@/domain/diff';
import { loadViewer } from '@/content/viewer';
import { getCtx } from '@/runtime';
import { currentActor, orNotFound, requireUser } from '@/web/session';

const num = (v: unknown) => (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : undefined);
const STATUS_BADGE: Record<FileDiff['status'], string> = { added: 'badge badge-ok', removed: 'badge badge-danger', changed: 'badge badge-accent', same: 'badge' };

export default async function DiffPage({ params, searchParams }: PageProps<'/a/[id]/diff'>) {
  const { id } = await params;
  const sp = await searchParams;
  const user = await requireUser(`/a/${id}/diff`);
  const ctx = await getCtx();
  const actor = currentActor(user);
  const v = await orNotFound(loadViewer(ctx, actor, { artifactId: id }));
  const to = num(sp.to) ?? v.version.number;
  const from = num(sp.from) ?? Math.max(1, to - 1);
  const split = sp.view === 'split';
  const { files } = await orNotFound(diffVersions(ctx, actor, { artifactId: id, from, to }));
  const changed = files.filter((f) => f.status !== 'same');
  const toggleHref = `/a/${id}/diff?from=${from}&to=${to}${split ? '' : '&view=split'}`;
  const options = v.versions.map((x) => x.number);

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <div className="crumbs"><Link href={`/a/${id}`}>{v.artifact.title}</Link> / diff</div>
          <h1>v{from} → v{to}</h1>
          <p className="sub">{changed.length} changed file{changed.length === 1 ? '' : 's'} · {files.length - changed.length} unchanged</p>
        </div>
        <form className="inline-form" method="get" action={`/a/${id}/diff`}>
          <label>From <select name="from" defaultValue={from}>{options.map((n) => <option key={n} value={n}>v{n}</option>)}</select></label>
          <label>To <select name="to" defaultValue={to}>{options.map((n) => <option key={n} value={n}>v{n}</option>)}</select></label>
          {split && <input type="hidden" name="view" value="split" />}
          <button className="btn btn-sm" type="submit">Compare</button>
          <Link className="btn btn-sm btn-ghost" href={toggleHref}>{split ? 'Unified' : 'Side by side'}</Link>
        </form>
      </div>

      <section className="card">
        <ul className="list diff-files">
          {files.map((f) => (
            <li key={f.path}><span className={STATUS_BADGE[f.status]}>{f.status}</span> {f.status === 'same' ? <span className="meta">{f.path}</span> : <a href={`#f-${encodeURIComponent(f.path)}`}>{f.path}</a>}</li>
          ))}
        </ul>
      </section>

      {changed.map((f) => (
        <section className="card diff-file" key={f.path} id={`f-${encodeURIComponent(f.path)}`}>
          <div className="card-head"><h2 className="mono">{f.path}</h2><span className={STATUS_BADGE[f.status]}>{f.status}</span></div>
          <FileBody f={f} split={split} />
        </section>
      ))}
      {!changed.length && <p className="empty">These versions are identical.</p>}
    </main>
  );
}

function FileBody({ f, split }: { f: FileDiff; split: boolean }) {
  if (f.kind === 'image') {
    // Plain <img>: sources are token URLs on the isolated content host; next/image would proxy them through the app.
    /* eslint-disable @next/next/no-img-element */
    return (
      <div className="diff-images">
        <figure>{f.fromSrc ? <img src={f.fromSrc} alt={`${f.path} before`} referrerPolicy="no-referrer" /> : <span className="meta">—</span>}<figcaption>Before</figcaption></figure>
        <figure>{f.toSrc ? <img src={f.toSrc} alt={`${f.path} after`} referrerPolicy="no-referrer" /> : <span className="meta">—</span>}<figcaption>After</figcaption></figure>
      </div>
    );
    /* eslint-enable @next/next/no-img-element */
  }
  if (f.kind !== 'text' || !f.hunks) {
    return <p className="empty">{f.kind === 'too_large' ? 'File is too large to diff (over 1 MB). Open both versions to compare.'
          : f.kind === 'too_different' ? 'The versions differ too much for a line diff. Open both versions to compare.'
          : 'Binary file — open both versions to compare.'}</p>;
  }
  return split ? <SplitView hunks={f.hunks} /> : <UnifiedView hunks={f.hunks} />;
}

const SIGN = { add: '+', del: '-', ctx: ' ' } as const;

function UnifiedView({ hunks }: { hunks: Hunk[] }) {
  return (
    <pre className="diff">
      {hunks.map((h, i) => h.type === 'skip'
        ? <div key={i} className="diff-skip">⋯ {h.count} unchanged line{h.count === 1 ? '' : 's'}</div>
        : h.lines.map((l, j) => <div key={`${i}-${j}`} className={`diff-${h.type}`}>{SIGN[h.type]} {l}</div>))}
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
  return (
    <div className="table-wrap">
      <table className="diff-split">
        <tbody>
          {rows.map((r, i) => r.kind === 'skip'
            ? <tr key={i}><td colSpan={2} className="diff-skip">⋯ {r.count} unchanged lines</td></tr>
            : (
              <tr key={i}>
                <td className={r.kind === 'chg' && r.l !== undefined ? 'diff-del' : ''}><pre>{r.l ?? ''}</pre></td>
                <td className={r.kind === 'chg' && r.r !== undefined ? 'diff-add' : ''}><pre>{r.r ?? ''}</pre></td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}
