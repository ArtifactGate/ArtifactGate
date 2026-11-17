import MarkdownIt from 'markdown-it';

// Comments render on the app origin, so: raw HTML off, images off (no tracking pixels / external loads),
// markdown-it's default validateLink drops javascript:/vbscript:/file:/data: links.
const md = new MarkdownIt({ html: false, linkify: true, breaks: true }).disable('image');

const defaultLinkOpen = md.renderer.rules.link_open ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  tokens[idx].attrSet('rel', 'noopener noreferrer nofollow');
  tokens[idx].attrSet('target', '_blank');
  return defaultLinkOpen(tokens, idx, options, env, self);
};

/** Comment body (markdown) → sanitized HTML safe to render on the app origin. */
export function renderCommentMarkdown(src: string): string {
  return md.render(src);
}
