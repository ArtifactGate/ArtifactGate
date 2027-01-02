'use client';

import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ChevronDownIcon, ChevronUpIcon, FileTextIcon, FolderIcon, MaximizeIcon, PanelLeftCloseIcon, PanelLeftOpenIcon, PrinterIcon } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { groupPages, pageLabel, pageUrl, parsePageMessage, type PageTitles } from './pages';
import { parseScrollMessage } from './selection';

export const FRAME_ID = 'artifact-frame';
/**
 * The visible artifact frame. cacheComponents keeps visited viewer pages in a hidden <Activity> (display: none) with
 * their DOM, so several frames can share FRAME_ID after moving between artifacts: pick the one on screen.
 */
export const frameElement = (): HTMLIFrameElement | null =>
  [...document.querySelectorAll<HTMLIFrameElement>(`iframe#${FRAME_ID}`)].find((f) => f.getClientRects().length > 0) ?? null;
export const frameWindow = (): Window | null => frameElement()?.contentWindow ?? null;

/**
 * A yes/no choice remembered per browser in localStorage, read through useSyncExternalStore (best effort: private
 * mode or blocked storage → not remembered). Other tabs follow through the `storage` event.
 */
function storedFlag(key: string) {
  const listeners = new Set<() => void>();
  return {
    subscribe: (cb: () => void) => {
      listeners.add(cb);
      window.addEventListener('storage', cb);
      return () => { listeners.delete(cb); window.removeEventListener('storage', cb); };
    },
    read: (): boolean | null => {
      try {
        const v = localStorage.getItem(key);
        return v === null ? null : v === '1';
      } catch {
        return null;
      }
    },
    write: (v: boolean) => {
      try { localStorage.setItem(key, v ? '1' : '0'); } catch { /* not remembered */ }
      listeners.forEach((cb) => cb());
    },
  };
}

const toolbarOpen = storedFlag('ag:toolbar-open');
const TOOLBAR_ID = 'viewer-toolbar';

type Chrome = { collapsed: boolean; setOpen: (v: boolean) => void };
const ChromeCtx = createContext<Chrome>({ collapsed: true, setOpen: () => {} });

const COLLAPSE_AFTER = 80; // px scrolled down before an open toolbar tucks away
const TOP = 8; // back at the top → an open toolbar comes back

/**
 * Viewer toolbar state. Collapsed by default (a one-line strip: title, "Show toolbar"); the reader's
 * choice is remembered per browser. An open toolbar still tucks away while the reader scrolls down inside the
 * artifact and comes back at the top. Scroll positions come from the bridge script in the frame; accepted only from
 * our own frame and validated (the frame runs untrusted code). The server renders it collapsed, so hydration matches.
 */
export function ChromeProvider({ children }: { children: ReactNode }) {
  const open = useSyncExternalStore(toolbarOpen.subscribe, toolbarOpen.read, () => null) ?? false;
  const [scrolledAway, setScrolledAway] = useState(false);
  const last = useRef(0);
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frameWindow()) return;
      const y = parseScrollMessage(e.data);
      if (y === null) return;
      if (y <= TOP) setScrolledAway(false);
      else if (y > last.current && y > COLLAPSE_AFTER) setScrolledAway(true);
      last.current = y;
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);
  const setOpen = (v: boolean) => {
    setScrolledAway(false);
    toolbarOpen.write(v);
  };
  return <ChromeCtx.Provider value={{ collapsed: !open || scrolledAway, setOpen }}>{children}</ChromeCtx.Provider>;
}

/**
 * The toolbar, or (collapsed) a one-line strip with `summary` (title) and "Show toolbar" at the right end, where
 * "Hide toolbar" sits. Comments and Present float over the artifact (ViewerBody), so they stay in reach either way.
 * The full toolbar stays mounted while collapsed (hidden), so open popovers/forms keep their state.
 */
export function ViewerToolbar({ summary, children }: { summary: ReactNode; children: ReactNode }) {
  const { collapsed, setOpen } = useContext(ChromeCtx);
  return (
    <>
      {collapsed && (
        <div className="border-b bg-background">
          <div className="flex items-center justify-between gap-3 px-4 py-1.5">
            <div className="flex min-w-0 items-center gap-2">{summary}</div>
            <Button variant="outline" size="sm" className="shrink-0" aria-expanded={false} aria-controls={TOOLBAR_ID} onClick={() => setOpen(true)}>
              <ChevronDownIcon /><span className="sr-only sm:not-sr-only">Show toolbar</span>
            </Button>
          </div>
        </div>
      )}
      <div id={TOOLBAR_ID} hidden={collapsed} className="border-b bg-background">{children}</div>
    </>
  );
}

/** A toolbar button's text, shown only on very wide screens (the button carries aria-label + title for the rest). */
export function ToolbarLabel({ children }: { children: ReactNode }) {
  return <span className="hidden 2xl:inline">{children}</span>;
}

/** Right end of the open toolbar, where the collapsed strip's "Show toolbar" sits. */
export function CollapseToolbarButton() {
  const { setOpen } = useContext(ChromeCtx);
  return (
    <Button variant="ghost" size="sm" className="shrink-0" aria-label="Hide toolbar" title="Hide toolbar" aria-expanded aria-controls={TOOLBAR_ID} onClick={() => setOpen(false)}>
      <ChevronUpIcon />
    </Button>
  );
}

/** Asks the bridge script in the frame to print the artifact (the frame is cross-origin; only it can). */
export function PrintButton() {
  // The page's own watermark (inside the frame, see src/content/annotate.ts) prints with it.
  const print = () => frameWindow()?.postMessage({ type: 'ag:print' }, '*');
  return (
    <Button variant="outline" size="sm" aria-label="Print" title="Print" onClick={print}>
      <PrinterIcon /><ToolbarLabel>Print</ToolbarLabel>
    </Button>
  );
}

/**
 * Fullscreen the artifact's stage (Esc exits): the frame and its watermark, no other chrome. Floats over the
 * artifact's top-right corner (ViewerBody).
 */
export function PresentButton({ className }: { className?: string }) {
  return (
    <Button variant="outline" size="sm" className={className} onClick={() => void frameElement()?.parentElement?.requestFullscreen?.().catch(() => toast.error('Your browser didn’t allow fullscreen.'))}>
      <MaximizeIcon /><span className="sr-only sm:not-sr-only">Present</span>
    </Button>
  );
}

const NARROW = '(max-width: 767px)';
const subscribeNarrow = (cb: () => void) => {
  const m = window.matchMedia(NARROW);
  m.addEventListener('change', cb);
  return () => m.removeEventListener('change', cb);
};
const pagesOpen = storedFlag('ag:pages-open'); // the wide-screen open/closed choice

/**
 * Pages of a multi-file artifact as a left sidebar (entry first, folders grouped). Hidden, it leaves a floating
 * "Pages" button at the artifact's top-left. Open by default on wide screens; the reader's choice is remembered
 * per browser. On narrow screens it lies over the artifact and closes after a pick.
 * Follows in-frame navigation through the bridge's ag:page report (own frame only, listed files only) and opens a
 * picked page in the frame with the same content token. Render with key={version id} so a version switch starts
 * again at the entry page; frameSrc may carry a newer token than the frame's own after a refresh, which is fine.
 */
export function PagesSidebar({ pages, frameSrc, titles = {}, initial }: { pages: string[]; frameSrc: string; titles?: PageTitles; initial?: string }) {
  const [current, setCurrent] = useState(initial && pages.includes(initial) ? initial : pages[0]);
  // The address follows the open page (?page=…, none for the entry), so a copied link opens the same page.
  // `null` state is Next's documented form: its patched replaceState then updates the router's URL too, so a later
  // refresh (comment posted, live poll) doesn't put the old address back. Only on the artifact page itself
  // (the intercepted /share dialog keeps the sidebar mounted).
  const [home] = useState(() => (typeof window === 'undefined' ? '' : window.location.pathname));
  useEffect(() => {
    if (window.location.pathname !== home) return;
    const url = new URL(window.location.href);
    if (current === pages[0]) url.searchParams.delete('page');
    else url.searchParams.set('page', current);
    if (url.href !== window.location.href) window.history.replaceState(null, '', url);
  }, [current, pages, home]);
  // Server render counts as narrow (closed), so hydration never mismatches; the client then follows the real width.
  const narrow = useSyncExternalStore(subscribeNarrow, () => window.matchMedia(NARROW).matches, () => true);
  const stored = useSyncExternalStore(pagesOpen.subscribe, pagesOpen.read, () => null); // wide screens: the remembered choice
  const [overlay, setOverlay] = useState(false); // narrow screens: open over the artifact, never remembered
  // Crossing the breakpoint drops the overlay state (React's "adjust state on change" pattern, no effect).
  const [wasNarrow, setWasNarrow] = useState(narrow);
  if (wasNarrow !== narrow) {
    setWasNarrow(narrow);
    setOverlay(false);
  }
  const open = narrow ? overlay : (stored ?? true);
  // Keyboard users follow the toggle: into the list on open (current page), back to the Pages button on close.
  const focusNext = useRef<'list' | 'button' | null>(null);
  const navRef = useRef<HTMLElement>(null);
  const showRef = useRef<HTMLButtonElement>(null);
  const setOpen = (v: boolean) => {
    focusNext.current = v ? 'list' : 'button';
    if (narrow) setOverlay(v);
    else pagesOpen.write(v);
  };
  useEffect(() => {
    const target = focusNext.current;
    focusNext.current = null;
    if (target === 'list') (navRef.current?.querySelector<HTMLElement>('[aria-current="page"]') ?? navRef.current?.querySelector<HTMLElement>('button'))?.focus();
    if (target === 'button') showRef.current?.focus();
  }, [open]);
  useEffect(() => {
    if (!(narrow && overlay)) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) { // a dialog above us handled it already
        focusNext.current = 'button';
        setOverlay(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [narrow, overlay]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frameWindow()) return;
      const file = parsePageMessage(e.data, pages);
      if (file) setCurrent(file);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [pages]);

  const pick = (p: string) => {
    const f = frameElement();
    if (f) f.src = pageUrl(frameSrc, p);
    setCurrent(p);
    if (narrow) {
      focusNext.current = 'button'; // the overlay closes: keep keyboard focus on the Pages button, not <body>
      setOverlay(false);
    }
  };

  if (!open) {
    return (
      <Button
        ref={showRef}
        variant="outline"
        size="sm"
        onClick={() => setOpen(true)}
        title="Show pages"
        className="absolute top-3 left-3 z-10 max-w-56 rounded-full max-sm:max-w-[calc(100%-9.5rem)] bg-background/95 shadow-md backdrop-blur dark:bg-background/95 dark:hover:bg-muted"
      >
        <PanelLeftOpenIcon /><span className="truncate">Pages · {pageLabel(current, pages[0], titles)}</span>
      </Button>
    );
  }
  return (
    <>
      {narrow && <button type="button" tabIndex={-1} aria-hidden="true" className="absolute inset-0 z-20 bg-black/35" onClick={() => setOpen(false)} />}
      <nav
        ref={navRef}
        aria-label="Pages"
        className={cn('flex w-56 shrink-0 flex-col gap-0.5 overflow-y-auto border-r bg-background p-2', narrow && 'absolute inset-y-0 left-0 z-30 w-72 shadow-xl')}
      >
        <div className="flex items-center justify-between pl-2">
          <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Pages · {pages.length}</span>
          <Button variant="ghost" size="icon-sm" aria-label="Hide pages" title="Hide pages" onClick={() => setOpen(false)}><PanelLeftCloseIcon /></Button>
        </div>
        {groupPages(pages, pages[0], titles).map((e) => e.kind === 'folder'
          ? <div key={`d:${e.folder}`} className="flex items-center gap-1.5 px-2 pt-3 pb-1 text-xs font-medium text-muted-foreground"><FolderIcon className="size-3.5" />{e.folder}</div>
          : (
            <button
              key={e.path}
              type="button"
              onClick={() => pick(e.path)}
              aria-current={e.path === current ? 'page' : undefined}
              title={e.path}
              className={cn(
                'flex min-h-8 items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                e.nested && 'pl-7',
                e.path === current ? 'bg-primary/10 font-medium text-primary hover:bg-primary/10' : 'text-foreground/80',
              )}
            >
              <FileTextIcon className="size-3.5 shrink-0" /><span className="truncate">{e.label}</span>
            </button>
          ))}
      </nav>
    </>
  );
}
