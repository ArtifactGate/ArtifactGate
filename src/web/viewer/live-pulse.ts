'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { AgentPresence } from '@/domain/presence';
import { frameWindow } from './viewer-chrome';

const LIVE_EVERY_MS = 20_000;
const LIVE_IDLE_STOP_MS = 30 * 60_000; // nobody moved or typed for 30 min: stop polling
/** Typing (or a dialog) in progress: don't refresh under the person's hands. */
const busy = () => {
  const el = document.activeElement;
  return !!el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.closest('[role="dialog"],[role="alertdialog"]') !== null);
};

/**
 * Live updates for the viewer: polls a small pulse (latest version + comment stamp + agents) while the tab is visible
 * and the person has been active in the last 30 min. New comments → refresh the page data. A new version is only
 * announced (`newer`): the page stays on the version it shows (pinned in the URL), so nothing changes under the reader.
 * One request at a time: a slow pulse is never overlapped by the next interval or a visibility change.
 */
export function useLivePulse(artifactId: string, pulse: { version: number; comments: string; agents: AgentPresence[] }) {
  const router = useRouter();
  const [newer, setNewer] = useState<number | null>(null);
  const [agents, setAgents] = useState(pulse.agents);
  useEffect(() => {
    let lastInput = Date.now();
    let seen = pulse.comments;
    let inFlight = false;
    const active = () => { lastInput = Date.now(); };
    const onMessage = (e: MessageEvent) => { if (e.source === frameWindow()) active(); }; // scrolling/selecting inside the frame
    const events = ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const;
    for (const ev of events) window.addEventListener(ev, active, { passive: true });
    window.addEventListener('message', onMessage);
    const tick = async () => {
      if (inFlight || document.visibilityState !== 'visible' || Date.now() - lastInput > LIVE_IDLE_STOP_MS || busy()) return;
      inFlight = true;
      try {
        const res = await fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/pulse`, { cache: 'no-store' }).catch(() => null);
        if (!res?.ok) return;
        const p = (await res.json()) as { version: number; comments: string; agents?: AgentPresence[] };
        if (p.version > pulse.version) setNewer(p.version);
        if (p.agents) setAgents(p.agents);
        if (p.comments !== seen) {
          seen = p.comments;
          router.refresh();
        }
      } finally {
        inFlight = false;
      }
    };
    const t = setInterval(tick, LIVE_EVERY_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') void tick(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('message', onMessage);
      for (const ev of events) window.removeEventListener(ev, active);
    };
  }, [router, artifactId, pulse.version, pulse.comments]);
  return { newer, agents };
}
