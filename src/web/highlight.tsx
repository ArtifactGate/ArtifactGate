import type { ReactNode } from 'react';

/**
 * Highlights case-insensitive literal occurrences of `query` inside `text` using plain React text nodes.
 */
export function Highlight({ text, query }: { text: string; query?: string }): ReactNode {
  const q = query?.trim();
  if (!q || !text) return text;
  const lower = text.toLowerCase();
  const qLower = q.toLowerCase();
  if (!qLower) return text;

  const out: ReactNode[] = [];
  let pos = 0;
  let k = 0;
  while (pos < text.length) {
    const idx = lower.indexOf(qLower, pos);
    if (idx === -1) {
      out.push(text.slice(pos));
      break;
    }
    if (idx > pos) out.push(text.slice(pos, idx));
    const end = Math.min(text.length, idx + q.length);
    out.push(
      <mark key={k++} className="rounded-xs bg-primary/15 px-0.5 font-medium text-foreground">
        {text.slice(idx, end)}
      </mark>,
    );
    pos = Math.max(end, idx + 1);
  }
  return <>{out}</>;
}
