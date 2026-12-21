/**
 * Viewer watermark (entity setting `watermark`): "Name · email · date time UTC", tiled diagonally over the artifact so a
 * screenshot or photo shows who viewed it. Two layers, each redrawing itself when removed, hidden or restyled: one over
 * the frame in the app (`WatermarkLayer`), one inside HTML/Markdown pages from the content host (`markScript`, offset by
 * half a tile). Still a deterrent, not protection: browser tools or a cropped screenshot defeat it with effort.
 */

const MAX = 200;
const xml = (s: string) => s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** "Name · email", or just the email when the name is the email (or empty). */
export const watermarkText = (u: { name: string; email: string }) =>
  (u.name.trim() && u.name.trim().toLowerCase() !== u.email.toLowerCase() ? `${u.name.trim()} · ${u.email}` : u.email);

/** "2026-12-17 14:05 UTC" */
export const watermarkTime = (d: Date) => `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/** The line drawn on the artifact: who, plus when (when given). */
export const watermarkLine = (who: string, at?: Date) => (at ? `${who} · ${watermarkTime(at)}` : who).slice(0, MAX);

/**
 * One tile of the repeated background: the line rotated -30°, grey at low opacity so it reads on light and dark pages.
 * Each " · " part (name, email, time) gets its own row, and the tile fits the rotated block plus a gap, so long lines
 * from neighbouring tiles and from the half-tile-offset page layer don't run into each other.
 */
export function watermarkTile(line: string): { url: string; width: number; height: number } {
  const rows = line.slice(0, MAX).split(' · ');
  const long = Math.max(...rows.map((r) => r.length)) * 7.2; // ≈ px per character at 14px
  const tall = rows.length * 18;
  const width = Math.max(320, Math.round(long * 0.87 + tall * 0.5) + 120); // bounding box of the block rotated by 30°
  const height = Math.max(200, Math.round(long * 0.5 + tall * 0.87) + 100);
  const tspans = rows.map((r, i) => `<tspan x="${width / 2}" dy="${i ? 18 : -(rows.length - 1) * 9}">${xml(r)}</tspan>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">`
    + `<text y="${height / 2}" text-anchor="middle" dominant-baseline="middle" transform="rotate(-30 ${width / 2} ${height / 2})"`
    + ` font-family="ui-sans-serif,system-ui,sans-serif" font-size="14" fill="#808080" fill-opacity="0.28">${tspans}</text></svg>`;
  return { url: `url("data:image/svg+xml,${encodeURIComponent(svg)}")`, width, height };
}

/** Inline style of a watermark layer: `!important` everywhere, so no stylesheet can hide it. */
export function watermarkCss(tile: { url: string; width: number; height: number }, o: { position: 'absolute' | 'fixed'; offset?: boolean; z?: number }): string {
  const pos = o.offset ? `${Math.round(tile.width / 2)}px ${Math.round(tile.height / 2)}px` : '0 0';
  return [
    `position:${o.position}`, 'inset:0', `z-index:${o.z ?? 2147483647}`, 'pointer-events:none', 'user-select:none', 'display:block', 'visibility:visible',
    'opacity:1', 'margin:0', 'padding:0', 'border:0', 'transform:none', 'filter:none', 'clip-path:none', `background-image:${tile.url}`,
    `background-size:${tile.width}px ${tile.height}px`, `background-position:${pos}`, 'background-repeat:repeat',
    '-webkit-print-color-adjust:exact', 'print-color-adjust:exact',
  ].map((d) => `${d}!important`).join(';');
}
