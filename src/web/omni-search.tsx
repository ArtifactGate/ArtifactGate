'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Building2Icon, HomeIcon, KeyRoundIcon, LibraryIcon, SearchIcon, SettingsIcon, ShieldIcon, XIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import type { OmniSearchResult } from '@/domain/search';
import { cn } from '@/lib/utils';
import { Highlight } from '@/web/highlight';
import { KindIcon } from '@/web/kind-icon';

type QuickItem = { key: string; title: string; subtitle: string; href: string; icon: 'home' | 'library' | 'accounts' | 'tokens' | 'admin' | 'entity' };

function QuickGlyph({ kind }: { kind: QuickItem['icon'] }) {
  const cls = 'size-4 shrink-0 text-muted-foreground';
  if (kind === 'home') return <HomeIcon className={cls} strokeWidth={1.5} />;
  if (kind === 'library') return <LibraryIcon className={cls} strokeWidth={1.5} />;
  if (kind === 'accounts') return <SettingsIcon className={cls} strokeWidth={1.5} />;
  if (kind === 'tokens') return <KeyRoundIcon className={cls} strokeWidth={1.5} />;
  if (kind === 'admin') return <ShieldIcon className={cls} strokeWidth={1.5} />;
  return <Building2Icon className={cls} strokeWidth={1.5} />;
}

/** Global Cmd/Ctrl+K Omni-Search popover anchored below the topbar Search button. */
export function OmniSearch({ entities, isAdmin }: { entities: { slug: string; name: string }[]; isAdmin: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<OmniSearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [fetchedFor, setFetchedFor] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const resetState = () => {
    setQuery('');
    setResults([]);
    setFetchedFor('');
    setLoading(false);
    setActiveIndex(0);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (open) {
          setOpen(false);
          resetState();
        } else {
          setOpen(true);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  const trimmed = query.trim();

  useEffect(() => {
    if (!open || !trimmed) return;
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(trimmed)}`, { signal: ctrl.signal });
        if (!res.ok) throw new Error('search failed');
        const data = (await res.json()) as { results?: OmniSearchResult[] };
        if (!ctrl.signal.aborted) {
          setResults(data.results ?? []);
          setFetchedFor(trimmed);
          setActiveIndex(0);
        }
      } catch {
        if (!ctrl.signal.aborted) {
          setResults([]);
          setFetchedFor(trimmed);
        }
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    }, 150);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [open, trimmed]);

  const quickItems: QuickItem[] = useMemo(() => [
    ...entities.map((e) => ({ key: `entity:${e.slug}`, title: e.name, subtitle: `/e/${e.slug}`, href: `/e/${e.slug}`, icon: 'entity' as const })),
    { key: 'nav:home', title: 'Home', subtitle: 'Your entities and shared items', href: '/', icon: 'home' },
    { key: 'nav:library', title: 'Library', subtitle: 'Created by you and shared with you', href: '/library', icon: 'library' },
    { key: 'nav:tokens', title: 'API tokens', subtitle: 'Manage MCP tokens for coding agents', href: '/settings/tokens', icon: 'tokens' },
    { key: 'nav:accounts', title: 'Account settings', subtitle: 'Linked providers, password and sessions', href: '/settings/accounts', icon: 'accounts' },
    ...(isAdmin ? [{ key: 'nav:admin', title: 'Instance admin', subtitle: 'Entities, users, providers and audit log', href: '/admin', icon: 'admin' as const }] : []),
  ], [entities, isAdmin]);

  const titleResults = useMemo(() => (trimmed ? results.filter((r) => r.match === 'title') : []), [results, trimmed]);
  const contentResults = useMemo(() => (trimmed ? results.filter((r) => r.match === 'content') : []), [results, trimmed]);
  const orderedResults = useMemo(() => [...titleResults, ...contentResults], [titleResults, contentResults]);
  const navItems = trimmed ? orderedResults : quickItems;

  useEffect(() => {
    rowRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) resetState();
  };

  const openItem = (href: string) => {
    handleOpenChange(false);
    router.push(href);
  };

  const onInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!navItems.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => (i + 1) % navItems.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => (i - 1 + navItems.length) % navItems.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = navItems[activeIndex];
      if (target) openItem(target.href);
    }
  };

  const locationLabel = (r: OmniSearchResult) => {
    if (r.type === 'entity') return `Entity · /e/${r.slug}`;
    if (r.type === 'project') return `Project · ${r.entityName}${r.archived ? ' · archived' : ''}`;
    return r.projectName ? `${r.entityName} / ${r.projectName}` : r.entityName;
  };

  const renderResultRow = (r: OmniSearchResult, index: number) => (
    <button
      key={`${r.type}:${r.id}`}
      ref={(el) => { rowRefs.current[index] = el; }}
      type="button"
      role="option"
      aria-selected={activeIndex === index}
      onMouseEnter={() => setActiveIndex(index)}
      onClick={() => openItem(r.href)}
      className={cn(
        'flex w-full items-start gap-3 rounded-lg px-2.5 py-2 text-left transition-colors',
        activeIndex === index ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60',
      )}
    >
      <span className="mt-0.5 shrink-0">
        {r.type === 'entity'
          ? <Building2Icon className="size-4 text-muted-foreground" strokeWidth={1.5} />
          : <KindIcon kind={r.type === 'project' ? 'project' : r.kind ?? 'html'} />}
      </span>
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex min-w-0 items-center justify-between gap-x-2 max-sm:flex-wrap">
          <span className="truncate text-sm font-medium">
            <Highlight text={r.title} query={trimmed} />
          </span>
          <span className="max-w-full shrink-0 truncate text-xs text-muted-foreground">{locationLabel(r)}</span>
        </span>
        {r.snippet && (
          <span className="line-clamp-2 text-xs text-muted-foreground">
            <Highlight text={r.snippet} query={trimmed} />
          </span>
        )}
      </span>
    </button>
  );

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          aria-label="Search titles and content"
          className="h-8 w-8 pointer-coarse:max-sm:w-9 justify-center px-0 font-normal text-muted-foreground sm:w-44 sm:justify-between sm:px-2.5 md:w-60"
        >
          <span className="flex items-center gap-1.5">
            <SearchIcon />
            <span className="hidden sm:inline">Search…</span>
          </span>
          <kbd className="pointer-events-none hidden rounded border bg-muted px-1.5 py-0.5 font-mono text-xs leading-none text-muted-foreground sm:inline-block">⌘K</kbd>
        </Button>
      </PopoverTrigger>

      <PopoverContent
        side="bottom"
        align="end"
        sideOffset={8}
        collisionPadding={{ top: 64, right: 16, bottom: 16, left: 16 }}
        aria-label="Omni-Search"
        onOpenAutoFocus={(e) => { e.preventDefault(); inputRef.current?.focus(); }}
        style={{
          width: 'min(32rem, calc(100vw - 2rem))',
          maxHeight: 'min(28rem, var(--radix-popover-content-available-height, 28rem))',
        }}
        className="w-auto gap-0 overflow-hidden rounded-xl p-0 shadow-xl"
      >
        <div className="flex shrink-0 items-center gap-2 border-b px-3.5">
          <SearchIcon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setActiveIndex(0); }}
            onKeyDown={onInputKeyDown}
            placeholder="Search titles and artifact content…"
            aria-label="Search titles and artifact content"
            className="h-10 min-w-0 flex-1 bg-transparent text-sm outline-none pointer-coarse:text-base [&::-webkit-search-cancel-button]:hidden placeholder:text-muted-foreground"
          />
          {query && (
            <Button type="button" variant="ghost" size="icon-xs" aria-label="Clear search" onClick={() => { setQuery(''); setResults([]); setFetchedFor(''); setActiveIndex(0); inputRef.current?.focus(); }}>
              <XIcon />
            </Button>
          )}
          <kbd className="pointer-coarse:hidden rounded border bg-muted px-1.5 py-0.5 font-mono text-xs leading-none text-muted-foreground">Esc</kbd>
        </div>

        <div role="listbox" aria-label="Search results" style={{ maxHeight: '22rem' }} className="min-h-0 flex-1 overflow-y-auto p-2">
          {!trimmed ? (
            <div className="grid gap-0.5">
              <div className="px-2.5 py-1.5 text-xs font-medium text-muted-foreground">Quick jump</div>
              {quickItems.map((qItem, idx) => (
                <button
                  key={qItem.key}
                  ref={(el) => { rowRefs.current[idx] = el; }}
                  type="button"
                  role="option"
                  aria-selected={activeIndex === idx}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => openItem(qItem.href)}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors',
                    activeIndex === idx ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60',
                  )}
                >
                  <QuickGlyph kind={qItem.icon} />
                  <span className="truncate text-sm font-medium">{qItem.title}</span>
                  <span className="ml-auto truncate text-xs text-muted-foreground">{qItem.subtitle}</span>
                </button>
              ))}
            </div>
          ) : loading && fetchedFor !== trimmed ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Searching…</p>
          ) : orderedResults.length === 0 && fetchedFor === trimmed ? (
            <p className="py-8 text-center text-sm text-muted-foreground">No matches for “{trimmed}”.</p>
          ) : (
            <div className="grid gap-2">
              {titleResults.length > 0 && (
                <div className="grid gap-0.5">
                  <div className="flex items-center justify-between px-2.5 py-1 text-xs font-medium text-muted-foreground">
                    <span>Title matches</span>
                    <Badge variant="secondary" className="h-5 min-w-5 px-1.5 text-xs tabular-nums">{titleResults.length}</Badge>
                  </div>
                  {titleResults.map((r, i) => renderResultRow(r, i))}
                </div>
              )}
              {contentResults.length > 0 && (
                <div className="grid gap-0.5">
                  <div className="flex items-center justify-between px-2.5 py-1 text-xs font-medium text-muted-foreground">
                    <span>Content matches</span>
                    <Badge variant="secondary" className="h-5 min-w-5 px-1.5 text-xs tabular-nums">{contentResults.length}</Badge>
                  </div>
                  {contentResults.map((r, i) => renderResultRow(r, titleResults.length + i))}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-between border-t bg-muted/40 px-3.5 py-2 text-xs text-muted-foreground pointer-coarse:hidden">
          <span>↑↓ navigate · ↵ open · Esc close</span>
          <span>Title matches first</span>
        </div>
      </PopoverContent>
    </Popover>
  );
}
