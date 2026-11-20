import { entryPath } from '@/domain/paths';
import { renderMarkdownBody } from './markdown';
import { collapseWs, visibleText } from './visible-text';

const MAX_FILE_BYTES = 1_000_000;
const MAX_SEARCH_TEXT = 200_000;

/** Prose artifact files included in full-text search indexing (skips CSS/JS/SVG/binary assets). */
export const isSearchableProsePath = (path: string): boolean => /\.(html|htm|md|txt)$/i.test(path);

/**
 * Extracts normalized, readable plain text from an artifact version's entry and prose files.
 * Entry file comes first so snippets and size caps prioritize primary document content.
 */
export function extractSearchText(kind: 'html' | 'markdown' | 'file', files: { path: string; bytes: Uint8Array }[]): string {
  const entry = entryPath(kind, files.map((f) => f.path));
  const sorted = files
    .filter((f) => isSearchableProsePath(f.path))
    .sort((a, b) => (a.path === entry ? -1 : b.path === entry ? 1 : a.path.localeCompare(b.path)));

  const parts: string[] = [];
  let total = 0;
  for (const f of sorted) {
    if (total >= MAX_SEARCH_TEXT) break;
    const raw = new TextDecoder().decode(f.bytes.subarray(0, MAX_FILE_BYTES));
    const lower = f.path.toLowerCase();
    const extracted = lower.endsWith('.md')
      ? visibleText(renderMarkdownBody(raw))
      : lower.endsWith('.txt')
        ? collapseWs(raw)
        : visibleText(raw);
    if (!extracted) continue;
    parts.push(extracted);
    total += extracted.length + 1;
  }
  return parts.join(' ').slice(0, MAX_SEARCH_TEXT);
}

/**
 * Builds a compact plain-text excerpt centered on the first literal case-insensitive match of `query`.
 */
export function buildSnippet(bodyText: string, query: string, maxLen = 140): string {
  const q = query.trim();
  if (!q || !bodyText) return '';
  const idx = bodyText.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return '';

  const half = Math.max(24, Math.floor((maxLen - q.length) / 2));
  let start = Math.max(0, idx - half);
  let end = Math.min(bodyText.length, start + Math.max(maxLen, q.length));
  if (end - start < maxLen && start > 0) start = Math.max(0, end - maxLen);

  if (start > 0) {
    const sp = bodyText.indexOf(' ', start);
    if (sp !== -1 && sp < idx && sp - start <= 16) start = sp + 1;
  }
  if (end < bodyText.length) {
    const sp = bodyText.lastIndexOf(' ', end);
    if (sp > idx + q.length && end - sp <= 16) end = sp;
  }

  const slice = bodyText.slice(start, end).trim();
  return `${start > 0 ? '…' : ''}${slice}${end < bodyText.length ? '…' : ''}`;
}
