/**
 * How the viewer shows the single file of a `file` artifact, decided by its content type (never by what the
 * publisher claimed):
 * - media: image/audio/video in a small generated page inside the sandboxed frame
 * - inline: text, SVG, HTML — the file itself in the sandboxed frame (text types served as text/plain)
 * - pdf: the browser's PDF viewer, which refuses sandboxed frames: see serve.ts for the narrow exception
 * - download: anything else; no frame, a download card
 */
export type FileView = 'media' | 'inline' | 'pdf' | 'download';

export function fileView(contentType: string): FileView {
  const t = contentType.split(';')[0].trim().toLowerCase();
  if (t === 'application/pdf') return 'pdf';
  if (t === 'image/svg+xml' || t === 'text/html' || t === 'text/markdown') return 'inline';
  if (t.startsWith('image/') || t.startsWith('audio/') || t.startsWith('video/')) return 'media';
  if (t.startsWith('text/') || t === 'application/json' || t === 'application/xml') return 'inline';
  return 'download';
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The page shown for a media file: the file itself (relative URL, same content token), centered, nothing else. */
export function mediaPage(path: string, contentType: string, title: string): string {
  const src = `./${path.split('/').map(encodeURIComponent).join('/')}`;
  const t = contentType.toLowerCase();
  const el = t.startsWith('image/')
    ? `<img src="${esc(src)}" alt="${esc(title)}">`
    : t.startsWith('audio/')
      ? `<audio controls preload="metadata" src="${esc(src)}"></audio>`
      : `<video controls preload="metadata" src="${esc(src)}"></video>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>`
    + '<style>html,body{margin:0;height:100%}body{display:grid;place-items:center;background:#18181b}'
    + 'img,video{max-width:100%;max-height:100vh;object-fit:contain}audio{width:min(40rem,92vw)}</style></head>'
    + `<body>${el}</body></html>`;
}
