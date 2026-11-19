import type { Anchor } from '@/domain/comments';

const MAX_QUOTE = 500;
const MAX_CONTEXT = 64;

/**
 * Validates a selection message from the artifact frame. The frame runs untrusted artifact JS, so this
 * accepts only plain strings, clamps lengths, and returns null for anything else or a cleared selection.
 */
export function parseSelectionMessage(data: unknown): Anchor | null {
  if (!data || typeof data !== 'object') return null;
  const m = data as Record<string, unknown>;
  if (m.type !== 'ag:selection' || typeof m.file !== 'string' || typeof m.quote !== 'string') return null;
  const quote = m.quote.trim().slice(0, MAX_QUOTE);
  if (!m.file || !quote) return null;
  const ctx = (v: unknown) => (typeof v === 'string' && v ? v.slice(0, MAX_CONTEXT) : undefined);
  const prefix = ctx(m.prefix);
  const suffix = ctx(m.suffix);
  return { file: m.file.slice(0, 255), quote, ...(prefix && { prefix }), ...(suffix && { suffix }) };
}

/** Scroll position from the artifact frame: a finite, non-negative number or null (untrusted, like selections). */
export function parseScrollMessage(data: unknown): number | null {
  if (!data || typeof data !== 'object') return null;
  const m = data as Record<string, unknown>;
  return m.type === 'ag:scroll' && typeof m.y === 'number' && Number.isFinite(m.y) && m.y >= 0 ? m.y : null;
}

/** A link the artifact frame couldn't open itself (untrusted): a non-empty string of at most 512 chars, or null. */
export function parseOpenMessage(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const m = data as Record<string, unknown>;
  return m.type === 'ag:open' && typeof m.href === 'string' && m.href.length > 0 && m.href.length <= 512 ? m.href : null;
}
