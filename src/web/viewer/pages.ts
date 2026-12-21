/** Pages of a multi-file artifact for the viewer's Pages menu. Pure: used by the server (list) and the client (menu). */

const DOC = /\.(md|markdown|html?)$/i;

/** Document files of a version (Markdown/HTML), the entry file first, the rest sorted by path. */
export function listPages(paths: string[], entry: string): string[] {
  return [...(paths.includes(entry) ? [entry] : []), ...paths.filter((p) => DOC.test(p) && p !== entry).sort()];
}

/** Page titles by path (first heading), when the server found one. */
export type PageTitles = Record<string, string>;

export const pageLabel = (path: string, entry: string, titles: PageTitles = {}): string =>
  titles[path] ?? (path === entry ? 'Start' : path.replace(DOC, ''));

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
// Control, zero-width and bidi characters: a title must not reorder or hide the text around it in the menu.
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g;
const decode = (m: string, e: string) => {
  if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
  const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return Number.isInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m; // out of range: keep the text
};
const clean = (s: string) => Array.from(s.replace(/&(#\d{1,8}|#x[0-9a-f]{1,8}|[a-z]{1,10});/gi, decode).replace(INVISIBLE, '').replace(/\s+/g, ' ').trim())
  .slice(0, 80).join(''); // by code point: never half a surrogate pair

const MAX_LINE = 1000;

/** Markdown: the first `#`/`##` heading line, outside front matter and code fences. Linear: a line scan, no backtracking. */
function markdownHeading(text: string): string | null {
  const lines = text.split('\n');
  let i = 0;
  if (lines[0]?.trim() === '---') { // front matter
    for (i = 1; i < lines.length && lines[i].trim() !== '---'; i++);
    i++;
  }
  let fence: string | null = null;
  for (; i < lines.length; i++) {
    const line = lines[i].slice(0, MAX_LINE);
    const f = /^ {0,3}(```|~~~)/.exec(line)?.[1];
    if (f) { fence = fence === f ? null : fence ?? f; continue; }
    if (fence) continue;
    const m = /^ {0,3}(#{1,2})[ \t]/.exec(line);
    if (!m) continue;
    let t = line.slice(m[0].length);
    let end = t.length; // closing #s and spaces, without a backtracking regex
    while (end > 0 && (t[end - 1] === '#' || t[end - 1] === ' ' || t[end - 1] === '\t')) end--;
    t = t.slice(0, end);
    return t.replace(/!?\[([^\]\n]{0,200})\]\([^)\n]{0,500}\)/g, '$1').replace(/[*_`~]/g, '');
  }
  return null;
}

/** Inner text of the first <tag>…</tag> (case-insensitive), at most 2 KB, by index search. */
function elementText(text: string, tag: string): string | null {
  const lower = text.toLowerCase();
  let at = 0;
  for (;;) {
    const open = lower.indexOf(`<${tag}`, at);
    if (open < 0) return null;
    const next = lower[open + tag.length + 1];
    if (next !== '>' && next !== ' ' && next !== '\t' && next !== '\n' && next !== '/') { at = open + 1; continue; }
    const gt = lower.indexOf('>', open);
    if (gt < 0) return null;
    const close = lower.indexOf(`</${tag}`, gt);
    return text.slice(gt + 1, close < 0 ? gt + 1 + 2048 : Math.min(close, gt + 1 + 2048)).replace(/<[^<>]*>/g, '');
  }
}

/**
 * A page's title for the Pages menu: Markdown's first `#`/`##` heading, HTML's first `<h1>` (else `<title>`).
 * Only text: inline Markdown and tags are stripped; null when there is none. Shown as React text, never as HTML.
 * Linear time on any input (pages are untrusted, up to 64 KB each).
 */
export function pageTitle(path: string, text: string): string | null {
  const raw = /\.(md|markdown)$/i.test(path) ? markdownHeading(text) : elementText(text, 'h1') ?? elementText(text, 'title');
  const t = raw === null ? '' : clean(raw);
  return t || null;
}

export type PageEntry = { kind: 'folder'; folder: string } | { kind: 'page'; path: string; label: string; nested: boolean };

/** Folder order as a tree: compared segment by segment, so `guide/sub` follows `guide`, before `guide-old`. */
function byTree(a: string, b: string): number {
  const x = a.split('/');
  const y = b.split('/');
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return x.length - y.length;
}

/** Sidebar rows: root pages first (entry first, as listed), then each folder (sorted) as a heading followed by its pages. */
export function groupPages(pages: string[], entry: string, titles: PageTitles = {}): PageEntry[] {
  const dir = (p: string) => p.slice(0, Math.max(p.lastIndexOf('/'), 0));
  const row = (p: string): PageEntry => ({ kind: 'page', path: p, label: titles[p] ?? (p === entry ? 'Start' : p.slice(p.lastIndexOf('/') + 1).replace(DOC, '')), nested: !!dir(p) });
  const folders = [...new Set(pages.map(dir).filter(Boolean))].sort(byTree);
  return [
    ...pages.filter((p) => !dir(p)).map(row),
    ...folders.flatMap((f): PageEntry[] => [{ kind: 'folder', folder: f }, ...pages.filter((p) => dir(p) === f).sort().map(row)]),
  ];
}

/** Frame URL of a page: the viewer's frameSrc (the version's root) plus the path, each segment encoded. */
export const pageUrl = (frameSrc: string, path: string): string => frameSrc + path.split('/').map(encodeURIComponent).join('/');

/** Page-load report from the artifact frame (untrusted): accepted only for a file in the version's page list. */
export function parsePageMessage(data: unknown, pages: string[]): string | null {
  if (!data || typeof data !== 'object') return null;
  const m = data as Record<string, unknown>;
  return m.type === 'ag:page' && typeof m.file === 'string' && pages.includes(m.file) ? m.file : null;
}

/**
 * Expiry (unix seconds) of the content token in a frame URL (`…/t/<token>/…`; the token starts with a 4-byte
 * big-endian expiry, see src/content/token.ts). 0 when it can't be read. Not a check: the server verifies tokens.
 */
export function tokenExpiry(url: string): number {
  const t = /\/t\/([A-Za-z0-9_-]{8,})\//.exec(url)?.[1];
  if (!t) return 0;
  try {
    const b = atob(t.slice(0, 8).replace(/-/g, '+').replace(/_/g, '/'));
    return ((b.charCodeAt(0) << 24) >>> 0) + (b.charCodeAt(1) << 16) + (b.charCodeAt(2) << 8) + b.charCodeAt(3);
  } catch {
    return 0;
  }
}
