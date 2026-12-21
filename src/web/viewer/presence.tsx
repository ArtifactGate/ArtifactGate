'use client';

import { useState } from 'react';
import { BotIcon } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import type { AgentPresence } from '@/domain/presence';

const AVATARS = 3;
/** Same agent, same colour (from its token id): a few fixed tones from the design palette, readable in both themes. */
const TONES = ['bg-indigo-500', 'bg-emerald-600', 'bg-amber-600', 'bg-sky-600', 'bg-rose-600', 'bg-violet-600'];
const tone = (id: string) => TONES[[...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 0) % TONES.length];
const initials = (name: string) => (name.match(/[\p{L}\p{N}]+/gu) ?? ['?']).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');
const ago = (iso: string, now: number) => {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  return s < 60 ? 'just now' : `${Math.round(s / 60)} min ago`;
};

/**
 * Agents working on this artifact (last 15 min): overlapping avatars at the frame's bottom-right, a list on click.
 * Data comes from the viewer's live poll (artifactPulse → agents); nothing renders when no agent is around.
 */
export function AgentPresenceStack({ agents }: { agents: AgentPresence[] }) {
  const [now, setNow] = useState(0); // "x min ago" is measured when the list opens
  if (!agents.length) return null;
  const shown = agents.slice(0, AVATARS);
  const label = `${agents.length} agent${agents.length === 1 ? '' : 's'} active on this artifact`;
  return (
    <Popover onOpenChange={(open) => { if (open) setNow(Date.now()); }}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          className="absolute right-4 bottom-4 z-10 flex items-center rounded-full border bg-background/90 py-1 pr-2.5 pl-1 shadow-md backdrop-blur hover:bg-accent"
        >
          <span className="flex -space-x-2">
            {shown.map((a) => (
              <span key={a.tokenId} className={`flex size-7 items-center justify-center rounded-full text-[11px] font-semibold text-white ring-2 ring-background ${tone(a.tokenId)}`}>
                {initials(a.agent)}
              </span>
            ))}
          </span>
          <BotIcon className="ml-1.5 size-4 text-muted-foreground" aria-hidden />
          {agents.length > AVATARS && <span className="ml-1 text-xs tabular-nums text-muted-foreground">+{agents.length - AVATARS}</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" side="top" className="w-72 p-0">
        <p className="border-b px-3 py-2 text-xs font-medium text-muted-foreground">Agents here in the last 15 minutes</p>
        <ul className="grid max-h-72 overflow-auto py-1">
          {agents.map((a) => (
            <li key={a.tokenId} className="flex items-start gap-2.5 px-3 py-2">
              <span className={`flex size-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold text-white ${tone(a.tokenId)}`}>{initials(a.agent)}</span>
              <span className="grid min-w-0 gap-0.5 text-sm">
                <span className="truncate font-medium" title={a.agent}>{a.agent}</span>
                <span className="truncate text-xs text-muted-foreground">{a.doing}{now ? ` · ${ago(a.at, now)}` : ''} · for {a.owner}</span>
              </span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
