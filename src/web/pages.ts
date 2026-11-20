/** Pages of a multi-file artifact for the viewer's Pages menu. Pure: used by the server (list) and the client (menu). */

const DOC = /\.(md|markdown|html?)$/i;

/** Document files of a version (Markdown/HTML), the entry file first, the rest sorted by path. */
export function listPages(paths: string[], entry: string): string[] {
  return [...(paths.includes(entry) ? [entry] : []), ...paths.filter((p) => DOC.test(p) && p !== entry).sort()];
}

export const pageLabel = (path: string, entry: string): string => (path === entry ? 'Start' : path.replace(DOC, ''));

export type PageEntry = { kind: 'folder'; folder: string } | { kind: 'page'; path: string; label: string; nested: boolean };

/** Folder order as a tree: compared segment by segment, so `guide/sub` follows `guide`, before `guide-old`. */
function byTree(a: string, b: string): number {
  const x = a.split('/');
  const y = b.split('/');
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return x.length - y.length;
}

/** Sidebar rows: root pages first (entry first, as listed), then each folder (sorted) as a heading followed by its pages. */
export function groupPages(pages: string[], entry: string): PageEntry[] {
  const dir = (p: string) => p.slice(0, Math.max(p.lastIndexOf('/'), 0));
  const row = (p: string): PageEntry => ({ kind: 'page', path: p, label: p === entry ? 'Start' : p.slice(p.lastIndexOf('/') + 1).replace(DOC, ''), nested: !!dir(p) });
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
