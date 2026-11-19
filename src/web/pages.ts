/** Pages of a multi-file artifact for the viewer's Pages menu. Pure: used by the server (list) and the client (menu). */

const DOC = /\.(md|markdown|html?)$/i;

/** Document files of a version (Markdown/HTML), the entry file first, the rest sorted by path. */
export function listPages(paths: string[], entry: string): string[] {
  return [...(paths.includes(entry) ? [entry] : []), ...paths.filter((p) => DOC.test(p) && p !== entry).sort()];
}

export const pageLabel = (path: string, entry: string): string => (path === entry ? 'Start' : path.replace(DOC, ''));

/** Frame URL of a page: the viewer's frameSrc (the version's root) plus the path, each segment encoded. */
export const pageUrl = (frameSrc: string, path: string): string => frameSrc + path.split('/').map(encodeURIComponent).join('/');

/** Page-load report from the artifact frame (untrusted): accepted only for a file in the version's page list. */
export function parsePageMessage(data: unknown, pages: string[]): string | null {
  if (!data || typeof data !== 'object') return null;
  const m = data as Record<string, unknown>;
  return m.type === 'ag:page' && typeof m.file === 'string' && pages.includes(m.file) ? m.file : null;
}
