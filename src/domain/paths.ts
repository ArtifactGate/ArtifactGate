import { InvalidInput } from './errors';

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', md: 'text/markdown; charset=utf-8',
  css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', json: 'application/json',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon',
  woff2: 'font/woff2', woff: 'font/woff', txt: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8', xml: 'application/xml', yaml: 'text/yaml; charset=utf-8', yml: 'text/yaml; charset=utf-8',
  pdf: 'application/pdf',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
  zip: 'application/zip', gz: 'application/gzip', tar: 'application/x-tar',
};

const ext = (p: string) => p.slice(p.lastIndexOf('.') + 1).toLowerCase();
export const isTextPath = (p: string) => /^(html|htm|md|css|js|json|svg|txt|csv|xml|ya?ml)$/.test(ext(p));

/** One spelling per path: Unicode NFC, lower case. `Data.json`, `data.JSON` and a decomposed `café` are one file. */
export const foldPath = (p: string): string => p.normalize('NFC').toLowerCase();

/**
 * A path as stored by new versions: validated (`checkFilePath`) and folded (`foldPath`). Throws InvalidInput.
 */
export function normalizeFilePath(p: string, opts: { anyExtension?: boolean } = {}): string {
  return foldPath(checkFilePath(p, opts));
}

/**
 * The stored path a request means: the exact one, else the one equal after folding. Versions published before paths
 * were folded may hold capitals; their links (and the bridge's) keep working either way. undefined = not there.
 */
export function pickPath(stored: readonly string[], requested: string): string | undefined {
  if (stored.includes(requested)) return requested;
  const want = foldPath(requested);
  return stored.find((s) => foldPath(s) === want);
}

/**
 * Validates an artifact-relative file path. Returns it unchanged or throws InvalidInput. Sites (html/markdown) are
 * limited to the known extensions; a `file` artifact (`anyExtension`) may hold any name — unknown types are served
 * as application/octet-stream and offered as a download.
 */
export function checkFilePath(p: string, opts: { anyExtension?: boolean } = {}): string {
  const bad = (why: string) => new InvalidInput(`invalid file path ${JSON.stringify(p.slice(0, 80))}: ${why}`, 'path');
  if (!p) throw bad('empty');
  if (p.length > 255) throw bad('longer than 255 characters');
  if (/[\u0000-\u001f\u007f\\:]/.test(p)) throw bad('control character, backslash, or colon');
  if (p.startsWith('/')) throw bad('absolute');
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.' || seg === '..') throw bad('empty, "." or ".." segment');
  }
  if (!opts.anyExtension && (!p.includes('.') || !Object.hasOwn(TYPES, ext(p)))) throw bad(`extension not allowed (${Object.keys(TYPES).join(', ')})`);
  return p;
}

/** The file a version opens with: index.html / index.md for sites, the single file of a `file` artifact. */
export function entryPath(kind: 'html' | 'markdown' | 'file', paths: string[]): string {
  if (kind === 'file') return paths[0] ?? '';
  return kind === 'markdown' ? 'index.md' : 'index.html';
}

// Object.hasOwn: a name like `x.constructor` must not reach Object.prototype.
export const contentTypeFor = (p: string): string => (p.includes('.') && Object.hasOwn(TYPES, ext(p)) && TYPES[ext(p)]) || 'application/octet-stream';
