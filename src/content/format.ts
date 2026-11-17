import beautify from 'js-beautify';

// js-beautify, not Prettier: agent-written HTML is often invalid in ways browsers forgive (e.g. a stray quote
// in an onclick) and Prettier refuses to format it at all. js-beautify always produces output.
const FORMAT: Record<string, (s: string) => string> = {
  html: (s) => beautify.html(s, { indent_size: 2, wrap_line_length: 0, end_with_newline: true }),
  css: (s) => beautify.css(s, { indent_size: 2, end_with_newline: true }),
  js: (s) => beautify.js(s, { indent_size: 2, end_with_newline: true }),
  json: (s) => `${JSON.stringify(JSON.parse(s), null, 2)}\n`, // one key per line; throws on invalid JSON
};
const EXT: Record<string, keyof typeof FORMAT> = { html: 'html', htm: 'html', css: 'css', js: 'js', mjs: 'js', cjs: 'js', json: 'json' };
/** Formatting is synchronous CPU work; keep it to sizes that take well under a second. */
export const MAX_FORMAT_BYTES = 256 * 1024;

const formatterFor = (path: string) => FORMAT[EXT[path.split('.').pop()?.toLowerCase() ?? '']];
export const canFormat = (path: string) => !!formatterFor(path);

/**
 * Pretty-print both sides of a diff with the same formatter, or neither (formatting only one side
 * would make every line look changed). Returns null when a side is too big or doesn't parse (JSON).
 */
export function formatPair(path: string, a: string, b: string): [string, string] | null {
  const f = formatterFor(path);
  if (!f || Math.max(a.length, b.length) > MAX_FORMAT_BYTES) return null;
  try {
    return [a ? f(a) : '', b ? f(b) : '']; // an absent side (file added/removed) stays empty
  } catch {
    return null;
  }
}
