const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

export const collapseWs = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * Approximates the text a browser shows for an HTML document: drops script/style/comments and tags,
 * decodes common entities, collapses whitespace. Used to check whether a comment's quote (taken from
 * the rendered page) still appears in a version.
 * Every pattern also ends at end-of-input: an unclosed comment/element/tag hides the rest (as in a browser) and is
 * matched once, so a run of unclosed openers costs linear time instead of a rescan from each one.
 */
export function visibleText(html: string): string {
  const text = html
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/<(script|style|template|noscript)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
    .replace(/<[^>]*(?:>|$)/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
      }
      return NAMED[e.toLowerCase()] ?? m;
    });
  return collapseWs(text);
}
