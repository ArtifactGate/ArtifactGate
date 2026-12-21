'use client';

import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { watermarkCss, watermarkLine, watermarkTile } from './watermark';

// A clock that ticks once a minute; the server snapshot has no time (hydration-safe), the client fills it in.
const subscribe = (tick: () => void) => {
  const id = setInterval(tick, 15_000);
  return () => clearInterval(id);
};
const minute = () => Math.floor(Date.now() / 60_000);

/**
 * The tiled watermark over the artifact frame. It never takes clicks and is hidden from assistive tech. Its whole style
 * is inline `!important` (no stylesheet can hide it), and it puts itself back when removed, hidden or restyled (a
 * MutationObserver, plus a 1 s check). React renders only an empty div: the style is ours alone, so a re-render never
 * fights the repair.
 */
export function WatermarkLayer({ who }: { who: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const m = useSyncExternalStore(subscribe, minute, () => null);
  const css = watermarkCss(watermarkTile(watermarkLine(who, m === null ? undefined : new Date(m * 60_000))), { position: 'absolute', z: 5 });

  // Layout effect: its cleanup runs in the same commit that removes the node, so the observers are gone before they
  // could put an unmounted watermark back.
  useLayoutEffect(() => {
    const el = ref.current;
    const host = el?.parentElement;
    if (!el || !host) return;
    let alive = true;
    const repair = () => {
      if (!alive) return;
      if (!el.isConnected && host.isConnected) host.appendChild(el);
      if (el.getAttribute('style') !== css) el.setAttribute('style', css);
      for (const a of ['hidden', 'class', 'inert']) if (el.hasAttribute(a)) el.removeAttribute(a);
    };
    repair();
    const onHost = new MutationObserver(repair);
    onHost.observe(host, { childList: true });
    const onSelf = new MutationObserver(repair);
    onSelf.observe(el, { attributes: true });
    const timer = setInterval(repair, 1000);
    return () => {
      alive = false;
      onHost.disconnect();
      onSelf.disconnect();
      clearInterval(timer);
    };
  }, [css]);

  return <div ref={ref} aria-hidden="true" data-testid="watermark" />;
}
