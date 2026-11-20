/**
 * `attachment` header for any file name: an ASCII fallback (quotes, backslashes and control/non-ASCII characters
 * replaced) plus the exact name in RFC 5987 `filename*` form, so it stays safe whatever slugs may contain later.
 */
export function contentDisposition(filename: string, type: 'attachment' | 'inline' = 'attachment'): string {
  const ascii = filename.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
