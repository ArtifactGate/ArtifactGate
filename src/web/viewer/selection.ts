import type { RegionAnchor, TextAnchor } from '@/domain/comments';

const MAX_QUOTE = 500;
const MAX_CONTEXT = 64;

/**
 * Validates a selection message from the artifact frame. The frame runs untrusted artifact JS, so this
 * accepts only plain strings, clamps lengths, and returns null for anything else or a cleared selection.
 */
export function parseSelectionMessage(data: unknown): TextAnchor | null {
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

/**
 * A point/region picked on an image by the media bridge (untrusted): finite numbers clamped into the image, or null.
 * Tiny drags count as a point (w = h = 0).
 */
export function parseRegionMessage(data: unknown): RegionAnchor | null {
  if (!data || typeof data !== 'object') return null;
  const m = data as Record<string, unknown>;
  if (m.type !== 'ag:region' || typeof m.file !== 'string' || !m.file) return null;
  const n = (['x', 'y', 'w', 'h'] as const).map((k) => m[k]);
  if (!n.every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
  const c = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 10_000) / 10_000;
  const x = c(n[0] as number), y = c(n[1] as number);
  let w = c(Math.min(n[2] as number, 1 - x)), h = c(Math.min(n[3] as number, 1 - y));
  if (w < 0.01 && h < 0.01) w = h = 0;
  return { file: m.file.slice(0, 255), region: { x, y, w, h } };
}
