/** Comment drafts in localStorage (this browser only): kept while typing, restored on reload, cleared once posted
 * or on sign-out. No React here, so the top bar can clear them without loading the comments panel. */
// ── Drafts: an unsent comment or reply survives a reload (this browser only; cleared once posted). ──
// Keyed by user too: on a shared browser one person's unsent text never pre-fills another's form (and sign-out clears them).
export const draftKey = (userId: string, artifactId: string, threadId?: string) => `ag:draft:${userId}:${artifactId}${threadId ? `:${threadId}` : ''}`;
const DRAFT_MAX_AGE_MS = 14 * 24 * 3600e3;
export function readDraft(key: string): string {
  try {
    const d = JSON.parse(localStorage.getItem(key) ?? 'null') as { text?: unknown; at?: unknown } | null;
    if (!d || typeof d.text !== 'string' || typeof d.at !== 'number' || Date.now() - d.at > DRAFT_MAX_AGE_MS) return '';
    return d.text;
  } catch {
    return '';
  }
}
export function writeDraft(key: string, text: string): void {
  try {
    if (text.trim()) localStorage.setItem(key, JSON.stringify({ text, at: Date.now() }));
    else localStorage.removeItem(key);
  } catch { /* storage off (private mode): drafts just don't survive */ }
}
export const clearDraft = (key: string) => writeDraft(key, '');


/** Removes every saved draft in this browser (sign-out). */
export function clearAllDrafts(): void {
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith('ag:draft:')) localStorage.removeItem(k);
  } catch { /* storage off */ }
}

