# Mermaid in Markdown artifacts — plan (approved approach A, 2026-11-19)

Goal: ```mermaid fences in Markdown artifacts render as diagrams, with no third-party fetch.

- [ ] `mermaid@12.3.0` pinned exact (dependency). Serve `node_modules/mermaid/dist/mermaid.min.js` (classic script, sets global `mermaid`) from the **app host** at `/vendor/mermaid.js?v=<sha256 prefix>`; `immutable` cache when `v` matches. Content host keeps serving only `/t/<token>/…`.
- [ ] `src/content/vendor.ts`: `mermaidAsset(): Promise<{ bytes, hash }>` (read once, memoised).
- [ ] `src/content/markdown.ts`: fence `mermaid` → `<pre class="mermaid">escaped source</pre>` (body + search/comments keep the source text). `renderMarkdownPage(source, title, { mermaidSrc })` adds the script + `mermaid.initialize({ startOnLoad, securityLevel: 'strict', theme by prefers-color-scheme })` only when the page has a mermaid block.
- [ ] `src/content/serve.ts` passes `mermaidSrc`.
- Tests: markdown (fence → pre, escaping, script only when needed), content-serve (script URL), route (bytes, headers).
- Docs: using-artifactgate (Markdown section), SKILL.md, CLAUDE.md viewer note. Live check in a browser.
