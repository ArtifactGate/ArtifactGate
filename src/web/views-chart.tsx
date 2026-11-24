'use client';

import { useState } from 'react';

type Day = { day: string; views: number; viewers: number };

const H = 160; // plot height, px
const fmtDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en', { month: 'short', day: 'numeric', timeZone: 'UTC' });
/** Round, clean top for the y axis: 1, 2, 5 × 10^n at or above the max (never 0). */
function niceMax(max: number): number {
  if (max <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(max));
  return [1, 2, 5, 10].map((m) => m * p).find((v) => v >= max)!;
}

/**
 * Views per day, last 30 days: one series, so no legend (the heading names it). Columns in the accent colour
 * (validated against both themes' card surfaces), ≤ 24 px wide with a 4 px rounded cap and a square baseline, hairline
 * gridlines. Each column is focusable and shows its day, views and people on hover or focus; the same numbers are in
 * the table below the chart (tooltips enhance, never gate).
 */
export function ViewsChart({ days }: { days: Day[] }) {
  const [active, setActive] = useState<number | null>(null);
  const top = niceMax(Math.max(0, ...days.map((d) => d.views)));
  const ticks = [0, top / 2, top];
  const a = active === null ? null : days[active];
  return (
    <figure className="grid gap-2">
      <div className="relative grid grid-cols-[auto_minmax(0,1fr)] gap-x-2">
        {/* y axis */}
        <div className="relative w-8 text-right text-xs tabular-nums text-muted-foreground" style={{ height: H }} aria-hidden>
          {ticks.map((t) => (
            <span key={t} className="absolute right-0 -translate-y-1/2" style={{ top: H - (t / top) * H }}>{t.toLocaleString('en')}</span>
          ))}
        </div>
        <div className="relative" style={{ height: H }} onPointerLeave={() => setActive(null)}>
          {ticks.map((t) => (
            <div key={t} aria-hidden className="absolute inset-x-0 border-t border-border" style={{ top: H - (t / top) * H }} />
          ))}
          <ol className="absolute inset-0 flex items-end" aria-label="Views per day">
            {days.map((d, i) => (
              <li key={d.day} className="flex h-full min-w-0 flex-1 justify-center">
                <button
                  type="button"
                  aria-label={`${fmtDay(d.day)}: ${d.views} view${d.views === 1 ? '' : 's'}, ${d.viewers} ${d.viewers === 1 ? 'person' : 'people'}`}
                  onPointerEnter={() => setActive(i)}
                  onFocus={() => setActive(i)}
                  onBlur={() => setActive(null)}
                  className="group flex h-full w-full max-w-6 items-end px-px outline-none"
                >
                  <span
                    className={`block w-full rounded-t-[4px] bg-primary transition-opacity group-focus-visible:ring-2 group-focus-visible:ring-ring ${active !== null && active !== i ? 'opacity-60' : ''}`}
                    style={{ height: d.views ? Math.max(2, (d.views / top) * H) : 0 }}
                  />
                </button>
              </li>
            ))}
          </ol>
          {a && (
            <div
              role="status"
              // Inside the plot (a card clips anything above it), and anchored so it never runs past either edge:
              // bars in the left third get the tooltip to their right, in the right third to their left.
              className={`pointer-events-none absolute top-1 z-10 whitespace-nowrap rounded-md border bg-popover px-2.5 py-1.5 text-xs shadow-md ${
                active! < days.length / 3 ? '' : active! >= (days.length * 2) / 3 ? '-translate-x-full' : '-translate-x-1/2'}`}
              style={{ left: `${((active! + 0.5) / days.length) * 100}%` }}
            >
              <p className="font-semibold tabular-nums">{a.views.toLocaleString('en')} view{a.views === 1 ? '' : 's'}</p>
              <p className="text-muted-foreground">{fmtDay(a.day)} · {a.viewers} {a.viewers === 1 ? 'person' : 'people'}</p>
            </div>
          )}
        </div>
        {/* x axis: first, middle and last day only */}
        <div />
        <div className="flex justify-between pt-1 text-xs text-muted-foreground" aria-hidden>
          <span>{fmtDay(days[0].day)}</span>
          <span>{fmtDay(days[Math.floor(days.length / 2)].day)}</span>
          <span>{fmtDay(days.at(-1)!.day)}</span>
        </div>
      </div>
      <details className="text-sm">
        <summary className="cursor-pointer text-muted-foreground">Show as a table</summary>
        <table className="mt-2 w-full text-left text-sm tabular-nums">
          <thead className="text-xs text-muted-foreground"><tr><th className="py-1 font-normal">Day</th><th className="py-1 font-normal">Views</th><th className="py-1 font-normal">People</th></tr></thead>
          <tbody>
            {[...days].reverse().map((d) => (
              <tr key={d.day} className="border-t"><td className="py-1">{fmtDay(d.day)}</td><td className="py-1">{d.views}</td><td className="py-1">{d.viewers}</td></tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
