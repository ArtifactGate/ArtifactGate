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
const clean = (s: string) => s
  .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e: string) => (e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES[e.toLowerCase()] ?? m))
  .replace(/\s+/g, ' ').trim().slice(0, 80);

/**
 * A page's title for the Pages menu: Markdown's first `#`/`##` heading, HTML's first `<h1>` (else `<title>`).
 * Only text: inline Markdown and tags are stripped; null when there is none. Shown as React text, never as HTML.
 */
export function pageTitle(path: string, text: string): string | null {
  if (/\.(md|markdown)$/i.test(path)) {
    const body = text.replace(/^---\n[\s\S]*?\n---\n/, ''); // front matter
    const m = /^ {0,3}#{1,2}[ \t]+(.+?)[ \t#]*$/m.exec(body.replace(/^(```|~~~)[\s\S]*?^\1/gm, ''));
    if (!m) return null;
    const t = clean(m[1].replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`~]/g, ''));
    return t || null;
  }
  const h = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(text) ?? /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(text);
  const t = h ? clean(h[1].replace(/<[^>]*>/g, '')) : '';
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
