'use client';

import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { BotIcon, CheckCheckIcon, CheckIcon, ClockIcon, DownloadIcon, FileIcon, MapPinIcon, MessageSquareIcon, QuoteIcon, SquareDashedIcon, RotateCcwIcon, SendIcon, XIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import type { Anchor, CommentView, Region, RegionAnchor, Thread } from '@/domain/comments';
import type { ArtifactPendingDispatch } from '@/domain/dispatch';
import { cn } from '@/lib/utils';
import { clearDraft, draftKey, readDraft, writeDraft } from './drafts';
import type { ActionState } from './actions';
import { pageUrl, tokenExpiry, type PageTitles } from './pages';
import { parseOpenMessage, parseRegionMessage, parseSelectionMessage } from './selection';
import { ActionForm } from './ui';
import { FRAME_ID, frameWindow, PagesSidebar, PresentButton } from './viewer-chrome';
import type { AgentPresence } from '@/domain/presence';
import { AgentPresenceStack } from './presence';


const FRAME_REFRESH_AFTER_S = 11 * 3600;

// Client copy of the domain guard (the domain module is server-only).
const isRegion = (a: Anchor | null): a is RegionAnchor => !!a && 'region' in a && !!a.region;

type Pin = Region & { n: number; file: string; active: boolean };
/** Sends the image page its pins (one message per file it could be showing; the page ignores other files). */
function postPins(msg: string) {
  if (!msg) return;
  const { pins, pending, pendingFile } = JSON.parse(msg) as { pins: Pin[]; pending: Region | null; pendingFile: string | null };
  const files = new Set([...pins.map((p) => p.file), ...(pendingFile ? [pendingFile] : [])]);
  if (!files.size) frameWindow()?.postMessage({ type: 'ag:pins', pins: [], pending: null }, '*');
  for (const file of files) frameWindow()?.postMessage({ type: 'ag:pins', file, pins: pins.filter((p) => p.file === file), pending: pendingFile === file ? pending : null }, '*');
}

function AnchorLabel({ a }: { a: Anchor }) {
  if (!isRegion(a)) return <span className="line-clamp-2">{a.quote}</span>;
  const { w, h } = a.region;
  return <span>{w || h ? `Region on ${a.file} (${Math.round(w * 100)}% × ${Math.round(h * 100)}%)` : `Point on ${a.file}`}</span>;
}

type ServerAction = (prev: ActionState, fd: FormData) => Promise<ActionState>;
/** Server actions are passed in from the (server) page; client modules can't import inline server functions. */
type OpenLink = (artifactId: string, href: string) => Promise<{ url?: string; error?: string }>;

export type CommentActions = {
  add: ServerAction;
  reply: ServerAction;
  edit: ServerAction;
  remove: ServerAction;
  resolve: ServerAction;
  resolveAll: ServerAction;
  enqueueDispatch: ServerAction;
  cancelDispatch: ServerAction;
};
const ActionsCtx = createContext<CommentActions | null>(null);
const useActions = () => useContext(ActionsCtx)!;

/** `auto`: the user hasn't toggled and there are comments: the panel follows the screen width through CSS. */
type Ctx = { open: boolean; auto: boolean; setOpen: (v: boolean) => void };
const CommentsCtx = createContext<Ctx>({ open: false, auto: false, setOpen: () => {} });

/** Holds the panel's open/closed state for the toolbar toggle and the panel. Open by default on wide screens when there are comments. */
const WIDE = '(min-width: 1024px)';
const subscribeWide = (cb: () => void) => {
  const m = window.matchMedia(WIDE);
  m.addEventListener('change', cb);
  return () => m.removeEventListener('change', cb);
};

export function CommentsProvider({ hasComments, children }: { hasComments: boolean; children: ReactNode }) {
  // Until the user toggles, follow the screen width (server render: closed, then opens on wide screens if there are comments).
  const wide = useSyncExternalStore(subscribeWide, () => window.matchMedia(WIDE).matches, () => false);
  const [choice, setOpen] = useState<boolean | null>(null);
  const open = choice ?? (wide && hasComments);
  return <CommentsCtx.Provider value={{ open, auto: choice === null && hasComments, setOpen }}>{children}</CommentsCtx.Provider>;
}

export function CommentsToggle({ openCount, className }: { openCount: number; className?: string }) {
  const { open, setOpen } = useContext(CommentsCtx);
  return (
    <Button variant={open ? 'secondary' : 'outline'} size="sm" className={className} onClick={() => setOpen(!open)} aria-pressed={open}>
      <MessageSquareIcon />Comments
      {openCount > 0 && <Badge className="h-5 min-w-5 px-1.5 text-xs tabular-nums">{openCount}</Badge>}
    </Button>
  );
}

/** The sandboxed artifact frame plus the comments panel beside it (overlay on narrow screens). */
/** Textarea whose text is kept in localStorage under `draftKey` while typing, and restored on mount. */
function DraftTextarea({ draftKey: key, ...props }: { draftKey: string } & React.ComponentProps<typeof Textarea>) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    // After mount, not as defaultValue: the server render can't know the draft (no hydration mismatch).
    const el = ref.current;
    if (el && !el.value) el.value = readDraft(key);
  }, [key]);
  return <Textarea {...props} ref={ref} onInput={(e) => writeDraft(key, e.currentTarget.value)} />;
}

// Over the artifact: opaque in both themes (the outline variant's dark background is see-through, and artifact frames
// keep following the OS, so a dark app can sit over a white page).
const FLOATING = 'rounded-full shadow-md bg-background dark:bg-background hover:bg-muted dark:hover:bg-muted';
const LIVE_EVERY_MS = 20_000;
const LIVE_IDLE_STOP_MS = 30 * 60_000; // nobody moved or typed for 30 min: stop polling
/** Typing (or a dialog) in progress: don't refresh under the person's hands. */
const busy = () => {
  const el = document.activeElement;
  return !!el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.closest('[role="dialog"],[role="alertdialog"]') !== null);
};

/** A `file` artifact's single file: how to show it and where to download it. */
export type ViewerFile = { name: string; contentType: string; size: number; view: 'media' | 'inline' | 'pdf' | 'download'; downloadHref: string };

export function ViewerBody({ frameSrc, title, openLink, pages, pageTitles, initialPage, file, pulse, ...panel }: { frameSrc: string; title: string; openLink: OpenLink; pages: string[]; pageTitles?: PageTitles; initialPage?: string; file?: ViewerFile; pulse: { version: number; comments: string; agents: AgentPresence[] } } & PanelProps) {
  const { open, auto } = useContext(CommentsCtx);
  const openCount = panel.threads.filter((t) => !t.root.resolvedAt).length;
  const router = useRouter();
  // Live updates: poll a small pulse (latest version + comment stamp) while the tab is visible and the person has
  // been active in the last 30 min. New comments → refresh the page data. A new version is only announced: the page
  // stays on the version it shows (pinned in the URL), so nothing changes under the reader.
  const [newer, setNewer] = useState<number | null>(null);
  const [agents, setAgents] = useState(pulse.agents);
  useEffect(() => {
    const u = new URL(window.location.href);
    if (!u.searchParams.has('v')) {
      u.searchParams.set('v', String(panel.version));
      window.history.replaceState(window.history.state, '', u); // later refreshes render this version, not "latest"
    }
  }, [panel.version]);
  useEffect(() => {
    let lastInput = Date.now();
    let seen = pulse.comments;
    const active = () => { lastInput = Date.now(); };
    const onMessage = (e: MessageEvent) => { if (e.source === frameWindow()) active(); }; // scrolling/selecting inside the frame
    const events = ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const;
    for (const ev of events) window.addEventListener(ev, active, { passive: true });
    window.addEventListener('message', onMessage);
    const tick = async () => {
      if (document.visibilityState !== 'visible' || Date.now() - lastInput > LIVE_IDLE_STOP_MS || busy()) return;
      const res = await fetch(`/api/artifacts/${encodeURIComponent(panel.artifactId)}/pulse`, { cache: 'no-store' }).catch(() => null);
      if (!res?.ok) return;
      const p = (await res.json()) as { version: number; comments: string; agents?: AgentPresence[] };
      if (p.version > pulse.version) setNewer(p.version);
      if (p.agents) setAgents(p.agents);
      if (p.comments !== seen) {
        seen = p.comments;
        router.refresh();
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
  }, [router, panel.artifactId, pulse.version, pulse.comments]);
  // Every server refresh (e.g. after posting a comment) mints a new content token, so frameSrc changes. Keep the
  // first src per artifact version: a new src would reload the frame and drop the reader's page and scroll position.
  // Once a refresh brings a token 11 h newer than the frame's (tokens live 12 h), take it, or in-frame links would 404.
  const key = `${panel.artifactId}:${panel.version}`;
  // ?page=<path> (a listed page, not the entry) opens there.
  const startPage = initialPage && pages.includes(initialPage) && initialPage !== pages[0] ? initialPage : undefined;
  const [frame, setFrame] = useState({ key, src: startPage ? pageUrl(frameSrc, startPage) : frameSrc });
  if (frame.key !== key || tokenExpiry(frameSrc) - tokenExpiry(frame.src) > FRAME_REFRESH_AFTER_S) setFrame({ key, src: frameSrc });

  // Links the frame can't open itself (sibling artifacts): only from our own frame, validated, resolved by the server.
  // Artifact JS can post these without any click, so: one lookup at a time with a cooldown, and nothing it sent is shown.
  useEffect(() => {
    let live = true;
    let busyUntil = 0;
    const onMessage = async (e: MessageEvent) => {
      if (e.source !== frameWindow()) return;
      const href = parseOpenMessage(e.data);
      if (!href || Date.now() < busyUntil) return;
      busyUntil = Number.POSITIVE_INFINITY;
      try {
        const r = await openLink(panel.artifactId, href);
        if (!live) return; // left or hidden meanwhile: don't pull the user anywhere
        if (r.url) router.push(r.url);
        else toast.error(r.error ?? 'Something went wrong');
      } finally {
        busyUntil = Date.now() + 1000;
      }
    };
    window.addEventListener('message', onMessage);
    return () => { live = false; window.removeEventListener('message', onMessage); };
  }, [openLink, panel.artifactId, router]);
  return (
    <div className="relative flex min-h-0 flex-1">
      {pages.length > 1 && <PagesSidebar key={key} pages={pages} frameSrc={frameSrc} titles={pageTitles} initial={startPage} />}
      <div className="relative min-w-0 flex-1">
        {file?.view === 'download' ? <DownloadCard file={file} /> : file?.view === 'pdf' ? (
          // The only unsandboxed frame: browsers won't show PDFs in sandboxed frames. The content host serves
          // this response as application/pdf + nosniff, framed by the app only (src/content/serve.ts).
          <iframe key="pdf" id={FRAME_ID} className="size-full border-0 bg-white" title={title} src={frame.src} referrerPolicy="no-referrer" />
        ) : (
          <iframe
            key="sandboxed" // never reuse the unsandboxed PDF frame element for other content
            id={FRAME_ID}
            className={cn('size-full border-0', file?.view === 'media' ? 'bg-zinc-900' : 'bg-white')}
            title={title}
            src={frame.src}
            sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals"
            referrerPolicy="no-referrer"
          />
        )}
        {/* Floating over the artifact's top-right corner, like the Pages button on the left. */}
        <div className="absolute top-3 right-3 z-10 flex items-center gap-2">
          {newer && (
            <a href={`?v=${newer}`} className="rounded-full border bg-background/95 px-3 py-1.5 text-sm font-medium shadow-md backdrop-blur hover:bg-accent">
              v{newer} is available · Show
            </a>
          )}
          <CommentsToggle openCount={openCount} className={open ? 'rounded-full shadow-md' : FLOATING} />
          {file?.view !== 'download' && <PresentButton className={FLOATING} />}
        </div>
        <AgentPresenceStack agents={agents} />
      </div>
      {/* Auto mode renders the panel on the server too and lets CSS hide it below 1024 px (= WIDE): no closed-then-open
          flash on wide screens after hydration. Once the user toggles, `open` alone decides. */}
      {(open || auto) && <ActionsCtx.Provider value={panel.actions}><CommentsPanel {...panel} autoHidden={auto} shown={open} /></ActionsCtx.Provider>}
    </div>
  );
}

const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`);

/** Files the browser can't show (archives, binaries, office documents): name, type, size and a Download button. */
function DownloadCard({ file }: { file: ViewerFile }) {
  return (
    <div className="flex size-full items-center justify-center bg-muted/40 p-6">
      <div className="grid w-full max-w-sm justify-items-center gap-3 rounded-xl border bg-background p-6 text-center shadow-sm">
        <FileIcon className="size-10 text-muted-foreground" aria-hidden />
        <div className="grid min-w-0 gap-1">
          <span className="truncate font-medium" title={file.name}>{file.name}</span>
          <span className="text-xs text-muted-foreground">{file.contentType.split(';')[0]} · {fmtSize(file.size)}</span>
        </div>
        <p className="text-sm text-muted-foreground">This file can’t be shown in the browser.</p>
        <Button asChild><a href={file.downloadHref} download><DownloadIcon />Download</a></Button>
      </div>
    </div>
  );
}

type PanelProps = {
  /** The signed-in user (drafts are kept per user). */
  userId: string;
  artifactId: string;
  version: number;
  threads: Thread[];
  dispatches: ArtifactPendingDispatch[];
  canComment: boolean;
  actions: CommentActions;
};

function CommentsPanel({ userId, artifactId, version, threads, dispatches, canComment, autoHidden, shown: visible }: PanelProps & { autoHidden: boolean; shown: boolean }) {
  const actions = useActions();
  const { setOpen } = useContext(CommentsCtx);
  const [filter, setFilter] = useState<'open' | 'resolved'>('open');
  const shownRef = useRef(visible);
  useEffect(() => { shownRef.current = visible; }, [visible]);
  const canCommentRef = useRef(canComment);
  useEffect(() => { canCommentRef.current = canComment; }, [canComment]);
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const pinsMsg = useRef('');
  const [formKey, setFormKey] = useState(0);
  const [batchComposing, setBatchComposing] = useState(false);
  const batchFormId = useId();

  // Selections reported by the bridge script inside the artifact frame. The frame has an opaque origin
  // (CSP sandbox), so the message is accepted only when it comes from our own frame, then validated.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frameWindow()) return;
      const type = (e.data as { type?: unknown })?.type;
      if (type === 'ag:media-ready') { postPins(pinsMsg.current); return; }
      if (type !== 'ag:selection' && type !== 'ag:region') return;
      // Answer every pick with the current pins (the image page drops its own mark otherwise); a changed anchor re-sends below.
      if (type === 'ag:region') postPins(pinsMsg.current);
      if (!shownRef.current) return; // hidden by CSS (narrow, auto mode): don't keep a selection the reader never saw
      if (!canCommentRef.current) return; // nothing to post it with
      setAnchor(type === 'ag:region' ? parseRegionMessage(e.data) : parseSelectionMessage(e.data));
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const [flash, setFlash] = useState(0);
  const highlight = useCallback((a: Anchor | null, threadId?: string) => {
    setActiveId(isRegion(a) ? threadId ?? null : null);
    if (isRegion(a)) setFlash((n) => n + 1); // the pins effect below re-sends (and scrolls to it) even on a second click
    else if (a) frameWindow()?.postMessage({ type: 'ag:highlight', quote: a.quote, file: a.file }, '*'); // opaque-origin frame: '*' is the only target
  }, []);

  // Numbered pins for open threads anchored to a point/region of an image in this version, in list order.
  const pinOf = new Map<string, number>();
  for (const t of threads) if (!t.root.resolvedAt && t.anchorFound && isRegion(t.root.anchor)) pinOf.set(t.root.id, pinOf.size + 1);
  const msg = JSON.stringify({
    pins: [...pinOf].map(([id, n]): Pin => {
      const a = threads.find((t) => t.root.id === id)!.root.anchor as RegionAnchor;
      return { n, file: a.file, ...a.region, active: id === activeId };
    }),
    pending: isRegion(anchor) ? anchor.region : null,
    pendingFile: isRegion(anchor) ? anchor.file : null,
    flash,
  });
  useEffect(() => { pinsMsg.current = msg; postPins(msg); }, [msg]);
  // Closing the panel takes the pins off the image.
  useEffect(() => () => { frameWindow()?.postMessage({ type: 'ag:pins', pins: [], pending: null }, '*'); }, []);

  const shown = threads.filter((t) => (filter === 'open' ? !t.root.resolvedAt : !!t.root.resolvedAt));
  const counts = { open: threads.filter((t) => !t.root.resolvedAt).length, resolved: threads.filter((t) => t.root.resolvedAt).length };
  const batchDispatch = dispatches.find((d) => d.commentId === null);
  const byComment = new Map(dispatches.filter((d) => d.commentId).map((d) => [d.commentId!, d]));

  return (
    <aside
      aria-label="Comments"
      className={cn('absolute inset-0 z-20 flex flex-col border-l bg-background md:static md:w-96 md:shrink-0', autoHidden && 'max-lg:hidden')}
    >
      <div className="flex items-center justify-between gap-2 border-b px-4 py-2">
        <div className="flex gap-1" role="tablist" aria-label="Thread filter">
          {(['open', 'resolved'] as const).map((f) => (
            <Button type="button" key={f} role="tab" aria-selected={filter === f} variant={filter === f ? 'secondary' : 'ghost'} size="sm" onClick={() => setFilter(f)}>
              {f === 'open' ? 'Open' : 'Resolved'} <span className="tabular-nums text-muted-foreground">{counts[f]}</span>
            </Button>
          ))}
        </div>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Close comments" onClick={() => setOpen(false)}><XIcon aria-hidden="true" /></Button>
      </div>

      {filter === 'open' && counts.open > 0 && (batchDispatch || canComment) && (
        <div className="grid gap-2 border-b bg-muted/30 px-4 py-2.5">
          {batchDispatch ? (
            <div className="flex items-center justify-between gap-2">
              <DispatchBadge d={batchDispatch} />
              {batchDispatch.canCancel && (
                <ActionForm action={actions.cancelDispatch}>
                  <input type="hidden" name="dispatchId" value={batchDispatch.id} />
                  <Button type="submit" variant="ghost" size="xs" aria-label="Cancel send open threads to agent">Cancel</Button>
                </ActionForm>
              )}
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">Queue open feedback for an agent</span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                aria-expanded={batchComposing}
                aria-controls={batchComposing ? batchFormId : undefined}
                onClick={() => setBatchComposing((v) => !v)}
              >
                <SendIcon aria-hidden="true" />Send open to agent
              </Button>
            </div>
          )}
          {canComment && counts.open > 1 && counts.open <= 500 && ( /* the server's batch limit */
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">Done with all of them?</span>
              <ActionForm
                action={actions.resolveAll}
                confirm={{ title: `Resolve all ${counts.open} open threads?`, description: 'They move to Resolved; anyone can reopen one later.', action: 'Resolve all', safe: true }}
              >
                <input type="hidden" name="artifactId" value={artifactId} />
                <input type="hidden" name="version" value={version} />
                <Button type="submit" variant="outline" size="xs"><CheckCheckIcon aria-hidden="true" />Resolve all</Button>
              </ActionForm>
            </div>
          )}
          {batchDispatch?.note && (
            <p className="text-xs text-muted-foreground">{batchDispatch.note}</p>
          )}
          {batchComposing && !batchDispatch && canComment && (
            <DispatchComposeForm
              id={batchFormId}
              artifactId={artifactId}
              version={version}
              onClose={() => setBatchComposing(false)}
            />
          )}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {canComment ? (
          <div className="border-b p-4">
            <ActionForm key={formKey} action={actions.add} className="grid gap-2" onSuccess={() => { clearDraft(draftKey(userId, artifactId)); setAnchor(null); setFormKey((k) => k + 1); }}>
              <input type="hidden" name="artifactId" value={artifactId} />
              <input type="hidden" name="version" value={version} />
              <input type="hidden" name="anchor" value={anchor ? JSON.stringify(anchor) : ''} />
              {anchor ? (
                <div className="flex items-start gap-2 rounded-md border bg-muted/50 p-2 text-sm">
                  {isRegion(anchor)
                    ? (anchor.region.w || anchor.region.h ? <SquareDashedIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" /> : <MapPinIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />)
                    : <QuoteIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />}
                  <span className={cn('flex-1', !isRegion(anchor) && 'line-clamp-3 italic')}><AnchorLabel a={anchor} /></span>
                  <Button type="button" variant="ghost" size="icon-xs" aria-label={isRegion(anchor) ? 'Don’t pin to this spot' : 'Don’t pin to this text'} onClick={() => setAnchor(null)}><XIcon aria-hidden="true" /></Button>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">Tip: select text in the artifact, or click or drag on an image, to pin your comment to it.</p>
              )}
              <DraftTextarea draftKey={draftKey(userId, artifactId)} name="body" required maxLength={10000} placeholder="Add a comment (markdown)" aria-label="New comment" className="min-h-20" />
              <div className="flex justify-end"><Button size="sm" type="submit">Comment</Button></div>
            </ActionForm>
          </div>
        ) : (
          <p className="border-b px-4 py-3 text-sm text-muted-foreground">You have view-only access to this artifact.</p>
        )}

        {shown.length ? (
          <ol className="divide-y">
            {shown.map((t) => (
              <ThreadItem
                key={t.root.id}
                userId={userId}
                artifactId={artifactId}
                thread={t}
                version={version}
                canComment={canComment}
                dispatch={byComment.get(t.root.id) ?? null}
                pin={pinOf.get(t.root.id) ?? null}
                onHighlight={highlight}
              />
            ))}
          </ol>
        ) : (
          <p className="px-4 py-8 text-center text-sm text-muted-foreground">
            {filter === 'open' ? 'No open comments.' : 'No resolved comments.'}
          </p>
        )}
      </div>
    </aside>
  );
}

function DispatchBadge({ d }: { d: ArtifactPendingDispatch }) {
  const claimed = d.status === 'claimed';
  return (
    <Badge variant="secondary" className="gap-1">
      {claimed ? <BotIcon aria-hidden="true" /> : <ClockIcon aria-hidden="true" />}
      {claimed ? 'Claimed by agent' : 'Queued for agent'}
    </Badge>
  );
}

function DispatchComposeForm({
  id, artifactId, version, commentId, onClose,
}: {
  id: string; artifactId: string; version: number; commentId?: string; onClose: () => void;
}) {
  const actions = useActions();
  const noteId = `${id}-note`;
  return (
    <ActionForm action={actions.enqueueDispatch} className="grid gap-2" onSuccess={onClose}>
      <div id={id} className="grid gap-2">
        <input type="hidden" name="artifactId" value={artifactId} />
        <input type="hidden" name="version" value={version} />
        {commentId && <input type="hidden" name="commentId" value={commentId} />}
        <label htmlFor={noteId} className="text-xs font-medium text-foreground">
          Note for agent (optional)
        </label>
        <Textarea
          id={noteId}
          name="note"
          maxLength={2000}
          placeholder="Extra context or priority for the agent"
          className="min-h-14"
        />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" type="submit">Send to agent</Button>
        </div>
      </div>
    </ActionForm>
  );
}

function ThreadItem({ userId, artifactId, thread: t, version, canComment, dispatch, pin, onHighlight }: {
  userId: string; artifactId: string; thread: Thread; version: number; canComment: boolean; dispatch: ArtifactPendingDispatch | null; pin: number | null;
  onHighlight: (a: Anchor | null, threadId?: string) => void;
}) {
  const [replying, setReplying] = useState(false);
  const [sending, setSending] = useState(false);
  const dispatchFormId = useId();
  const actions = useActions();
  return (
    <li className={cn('grid gap-3 px-4 py-3', t.root.resolvedAt && 'opacity-80')}>
      {t.root.anchor && (
        <button
          type="button"
          onClick={() => onHighlight(t.root.anchor, t.root.id)}
          className={cn('flex items-start gap-2 rounded-md border-l-2 border-amber-400 bg-muted/50 px-2 py-1 text-left text-sm hover:bg-muted', !isRegion(t.root.anchor) && 'italic')}
          title="Show in the artifact"
        >
          {pin !== null && <span className="rounded-full bg-amber-400 px-1.5 text-xs font-semibold not-italic text-zinc-900">{pin}</span>}
          <AnchorLabel a={t.root.anchor} />
        </button>
      )}
      <div className="flex flex-wrap gap-1.5">
        {t.onVersion !== version && <Badge variant="outline">on v{t.onVersion}</Badge>}
        {t.anchorFound === false && <Badge variant="outline" className="text-muted-foreground">{isRegion(t.root.anchor) ? 'image not in this version' : 'quote not in this version'}</Badge>}
        {t.root.resolvedAt && <Badge variant="secondary">resolved</Badge>}
        {dispatch && <DispatchBadge d={dispatch} />}
      </div>
      {dispatch?.note && (
        <p className="text-xs text-muted-foreground">Agent note: {dispatch.note}</p>
      )}
      <CommentBody c={t.root} canComment={canComment} />
      {t.replies.length > 0 && (
        <ol className="grid gap-3 border-l pl-3">
          {t.replies.map((r) => <li key={r.id}><CommentBody c={r} canComment={canComment} /></li>)}
        </ol>
      )}
      {(canComment || dispatch?.canCancel) && (
        <div className="flex flex-wrap items-center gap-1">
          {canComment && !replying && <Button type="button" variant="ghost" size="xs" onClick={() => setReplying(true)}>Reply</Button>}
          {canComment && (
            <ActionForm action={actions.resolve}>
              <input type="hidden" name="commentId" value={t.root.id} />
              <input type="hidden" name="resolved" value={t.root.resolvedAt ? '0' : '1'} />
              <Button variant="ghost" size="xs" type="submit">
                {t.root.resolvedAt ? <><RotateCcwIcon aria-hidden="true" />Reopen</> : <><CheckIcon aria-hidden="true" />Resolve</>}
              </Button>
            </ActionForm>
          )}
          {canComment && !t.root.resolvedAt && !dispatch && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-expanded={sending}
              aria-controls={sending ? dispatchFormId : undefined}
              aria-label={`Send to agent: thread by ${t.root.author.name}`}
              onClick={() => setSending((v) => !v)}
            >
              <SendIcon aria-hidden="true" />Send to agent
            </Button>
          )}
          {dispatch?.canCancel && (
            <ActionForm action={actions.cancelDispatch}>
              <input type="hidden" name="dispatchId" value={dispatch.id} />
              <Button
                variant="ghost"
                size="xs"
                type="submit"
                aria-label={`Cancel send: thread by ${t.root.author.name}`}
              >
                Cancel send
              </Button>
            </ActionForm>
          )}
        </div>
      )}
      {sending && !t.root.resolvedAt && !dispatch && canComment && (
        <DispatchComposeForm
          id={dispatchFormId}
          artifactId={artifactId}
          version={version}
          commentId={t.root.id}
          onClose={() => setSending(false)}
        />
      )}
      {replying && (
        <ActionForm action={actions.reply} className="grid gap-2" onSuccess={() => { clearDraft(draftKey(userId, artifactId, t.root.id)); setReplying(false); }}>
          <input type="hidden" name="commentId" value={t.root.id} />
          <DraftTextarea draftKey={draftKey(userId, artifactId, t.root.id)} name="body" required maxLength={10000} placeholder="Reply" aria-label="Reply" className="min-h-16" autoFocus />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setReplying(false)}>Cancel</Button>
            <Button size="sm" type="submit">Reply</Button>
          </div>
        </ActionForm>
      )}
    </li>
  );
}

function CommentBody({ c, canComment }: { c: CommentView; canComment: boolean }) {
  const [editing, setEditing] = useState(false);
  const actions = useActions();
  if (c.deleted) return <p className="text-sm italic text-muted-foreground">Comment deleted.</p>;
  return (
    <div className="grid gap-1">
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate text-sm font-medium">{c.author.name}</span>
        <time className="shrink-0 text-xs text-muted-foreground" dateTime={c.createdAt} title={new Date(c.createdAt).toLocaleString()}>
          {relativeTime(c.createdAt)}{c.editedAt && ' · edited'}
        </time>
      </div>
      {editing ? (
        <ActionForm action={actions.edit} className="grid gap-2" onSuccess={() => setEditing(false)}>
          <input type="hidden" name="commentId" value={c.id} />
          <Textarea name="body" required maxLength={10000} defaultValue={c.bodyText} aria-label="Edit comment" className="min-h-16" autoFocus />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(false)}>Cancel</Button>
            <Button size="sm" type="submit">Save</Button>
          </div>
        </ActionForm>
      ) : (
        // bodyHtml comes from renderCommentMarkdown (no raw HTML, no images, unsafe links dropped).
        <div className="comment-body text-sm [&_a]:underline [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:font-mono [&_code]:text-xs [&_p]:my-1 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5" dangerouslySetInnerHTML={{ __html: c.bodyHtml }} />
      )}
      {!editing && canComment && (c.canEdit || c.canDelete) && (
        <div className="flex gap-1">
          {c.canEdit && <Button variant="ghost" size="xs" onClick={() => setEditing(true)}>Edit</Button>}
          {c.canDelete && (
            <ActionForm action={actions.remove} confirm={{ title: 'Delete this comment?', description: 'This cannot be undone.', action: 'Delete' }}>
              <input type="hidden" name="commentId" value={c.id} />
              <Button variant="ghost" size="xs" className="text-destructive" type="submit">Delete</Button>
            </ActionForm>
          )}
        </div>
      )}
    </div>
  );
}

function relativeTime(iso: string): string {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 60) return 'just now';
  const units: [number, Intl.RelativeTimeFormatUnit][] = [[60, 'minute'], [3600, 'hour'], [86400, 'day'], [604800, 'week']];
  const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  for (let i = units.length - 1; i >= 0; i--) {
    if (s >= units[i][0]) return rtf.format(-Math.floor(s / units[i][0]), units[i][1]);
  }
  return 'just now';
}
