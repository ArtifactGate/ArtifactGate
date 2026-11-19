'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDownIcon, ChevronUpIcon, FileTextIcon, MaximizeIcon, PanelTopOpenIcon, PrinterIcon } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { pageLabel, pageUrl, parsePageMessage } from './pages';
import { parseScrollMessage } from './selection';

export const FRAME_ID = 'artifact-frame';
/**
 * The visible artifact frame. cacheComponents keeps visited viewer pages in a hidden <Activity> (display: none) with
 * their DOM, so several frames can share FRAME_ID after moving between artifacts: pick the one on screen.
 */
export const frameElement = (): HTMLIFrameElement | null =>
  [...document.querySelectorAll<HTMLIFrameElement>(`iframe#${FRAME_ID}`)].find((f) => f.getClientRects().length > 0) ?? null;
export const frameWindow = (): Window | null => frameElement()?.contentWindow ?? null;

type Chrome = { collapsed: boolean; setCollapsed: (v: boolean) => void };
const ChromeCtx = createContext<Chrome>({ collapsed: false, setCollapsed: () => {} });

const COLLAPSE_AFTER = 80; // px scrolled down before the toolbar tucks away
const TOP = 8; // back at the top → show it again

/**
 * Viewer toolbar state: starts expanded, collapses into a floating button once the reader scrolls down
 * inside the artifact, and comes back at the top or on click. Scroll positions come from the bridge script
 * in the frame; accepted only from our own frame and validated (the frame runs untrusted code).
 */
export function ChromeProvider({ children }: { children: ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);
  const last = useRef(0);
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frameWindow()) return;
      const y = parseScrollMessage(e.data);
      if (y === null) return;
      if (y <= TOP) setCollapsed(false);
      else if (y > last.current && y > COLLAPSE_AFTER) setCollapsed(true);
      last.current = y;
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);
  return <ChromeCtx.Provider value={{ collapsed, setCollapsed }}>{children}</ChromeCtx.Provider>;
}

/** The toolbar area. Kept mounted while collapsed (hidden), so open popovers/forms keep their state. */
export function ViewerToolbar({ children }: { children: ReactNode }) {
  const { collapsed } = useContext(ChromeCtx);
  return <div hidden={collapsed} className="border-b bg-background">{children}</div>;
}

export function CollapseToolbarButton() {
  const { setCollapsed } = useContext(ChromeCtx);
  return (
    <Button variant="ghost" size="icon-sm" aria-label="Hide toolbar" title="Hide toolbar" onClick={() => setCollapsed(true)}><ChevronUpIcon /></Button>
  );
}

/** Floating button over the artifact that brings the toolbar back. */
export function ShowToolbarButton() {
  const { collapsed, setCollapsed } = useContext(ChromeCtx);
  if (!collapsed) return null;
  return (
    <Button
      variant="outline"
      size="icon"
      aria-label="Show toolbar"
      title="Show toolbar"
      onClick={() => setCollapsed(false)}
      className="absolute right-4 bottom-4 z-10 rounded-full bg-background/90 shadow-md backdrop-blur"
    >
      <PanelTopOpenIcon />
    </Button>
  );
}

/** Asks the bridge script in the frame to print the artifact (the frame is cross-origin; only it can). */
export function PrintButton() {
  return (
    <Button variant="outline" size="sm" onClick={() => frameWindow()?.postMessage({ type: 'ag:print' }, '*')}>
      <PrinterIcon />Print
    </Button>
  );
}

/** Fullscreen the artifact frame alone (Esc exits). */
export function PresentButton() {
  return (
    <Button variant="outline" size="sm" onClick={() => void frameElement()?.requestFullscreen?.().catch(() => toast.error('Your browser didn’t allow fullscreen.'))}>
      <MaximizeIcon />Present
    </Button>
  );
}

/**
 * Pages of a multi-file artifact (entry first). Follows in-frame navigation through the bridge's ag:page report
 * (own frame only, listed files only) and opens a picked page in the frame with the same content token.
 * Render with key={version id} so a version switch starts again at the entry page; frameSrc may carry a newer token
 * than the frame's own after a refresh, which is fine (both are valid for this version).
 */
export function PagesMenu({ pages, frameSrc }: { pages: string[]; frameSrc: string }) {
  const [current, setCurrent] = useState(pages[0]);
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frameWindow()) return;
      const file = parsePageMessage(e.data, pages);
      if (file) setCurrent(file);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [pages]);
  const open = (p: string) => {
    const f = frameElement();
    if (f) f.src = pageUrl(frameSrc, p);
    setCurrent(p);
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="max-w-56">
          <FileTextIcon /><span className="truncate">{pageLabel(current, pages[0])}</span><ChevronDownIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 min-w-48 overflow-y-auto">
        <DropdownMenuRadioGroup value={current} onValueChange={open}>
          {pages.map((p) => <DropdownMenuRadioItem key={p} value={p} className="whitespace-nowrap">{pageLabel(p, pages[0])}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
