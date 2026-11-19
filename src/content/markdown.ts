import MarkdownIt from 'markdown-it';

// html:false escapes raw HTML; markdown-it's default validateLink drops javascript:/vbscript:/file:/data: (except images).
const md = new MarkdownIt({ html: false, linkify: true, typographer: false });

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

// Absolute links open in a new tab: the sandboxed frame can't show other sites, app pages or downloads itself.
const linkOpen = md.renderer.rules.link_open ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  if (/^https?:\/\//i.test(String(tokens[idx].attrGet('href') ?? ''))) {
    tokens[idx].attrSet('target', '_blank');
    tokens[idx].attrSet('rel', 'noopener noreferrer');
  }
  return linkOpen(tokens, idx, options, env, self);
};

// ```mermaid fences become <pre class="mermaid"> (escaped source as text); the page script turns them into diagrams.
const fence = md.renderer.rules.fence!;
md.renderer.rules.fence = (tokens, idx, options, env, self) =>
  tokens[idx].info.trim().split(/\s+/)[0] === 'mermaid'
    ? `<pre class="mermaid">${escapeHtml(tokens[idx].content)}</pre>\n`
    : fence(tokens, idx, options, env, self);

const STYLE = `
:root{color-scheme:light dark;--fg:#1f2328;--muted:#59636e;--bg:#fff;--line:#d1d9e0;--code:#f6f8fa;--link:#0969da}
@media (prefers-color-scheme:dark){:root{--fg:#e6edf3;--muted:#9198a1;--bg:#0d1117;--line:#3d444d;--code:#151b23;--link:#4493f8}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:860px;margin:0 auto;padding:32px 20px 64px}
h1,h2,h3,h4{line-height:1.25;margin:1.5em 0 .5em}h1{font-size:2em;border-bottom:1px solid var(--line);padding-bottom:.3em}
h2{font-size:1.5em;border-bottom:1px solid var(--line);padding-bottom:.3em}a{color:var(--link)}
code{font:.875em ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--code);padding:.15em .35em;border-radius:6px}
pre{background:var(--code);padding:16px;border-radius:8px;overflow:auto}pre code{background:none;padding:0}
table{border-collapse:collapse;display:block;overflow:auto}th,td{border:1px solid var(--line);padding:6px 12px}
pre.mermaid{background:none;text-align:center}blockquote{margin:0;padding:0 1em;color:var(--muted);border-left:4px solid var(--line)}img{max-width:100%}hr{border:0;border-top:1px solid var(--line)}
@media print{:root{color-scheme:light;--fg:#1f2328;--muted:#59636e;--bg:#fff;--line:#d1d9e0;--code:#f6f8fa;--link:#1f2328}
main{max-width:none;padding:0}pre{white-space:pre-wrap;overflow:visible}table{display:table}h1,h2,h3,h4{break-after:avoid}pre,blockquote,table,img{break-inside:avoid}}
`;

/** Markdown → HTML fragment (same settings as artifact pages). */
export const renderMarkdownBody = (source: string): string => md.render(source);

const mermaidScript = (src: string) => `<script src="${escapeHtml(src)}"></script>
<script>mermaid.initialize({startOnLoad:true,securityLevel:'strict',theme:matchMedia('(prefers-color-scheme: dark)').matches?'dark':'default'})</script>`;

/**
 * Full HTML document for a Markdown artifact file. Served only from the isolated content host.
 * `mermaidSrc`: URL of the self-hosted mermaid bundle, loaded only when the page has a mermaid block.
 */
export function renderMarkdownPage(source: string, title: string, opts: { mermaidSrc?: string } = {}): string {
  const body = md.render(source);
  const scripts = opts.mermaidSrc && body.includes('<pre class="mermaid">') ? mermaidScript(opts.mermaidSrc) : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><style>${STYLE}</style></head>
<body><main>${body}</main>${scripts}</body></html>`;
}
