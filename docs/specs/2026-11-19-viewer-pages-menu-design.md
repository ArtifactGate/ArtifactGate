# Viewer pages menu — design (2026-11-19)

## Why
A multi-file Markdown/HTML artifact (e.g. the built-in Admin guide: `index.md` + six pages) shows as one artifact. Links inside it open other pages in the frame, but the viewer has no overview and no way back to the start. Goal: publishing a folder of pages gives clear navigation.

## Approaches
- **A. Pages menu in the viewer toolbar (picked)**: works for every multi-file artifact, follows in-frame navigation.
- B. Inject a "← Start" bar into every non-index Markdown page: Markdown only, no overview.
- C. Hand-edit the guides: fixes only the guides.

## Design
1. `ViewerData.pages: string[]` — the version's `.md`/`.markdown`/`.html`/`.htm` files; the entry (`index.md` / `index.html`) first, the rest sorted by path.
2. Toolbar "Pages" dropdown, shown only when `pages.length > 1`. Labels: entry → "Start"; others = path without extension (`notes/q4`). Current page marked.
3. Picking a page sets the visible frame's `src` to `frameSrc` + the path (each segment URI-encoded, as `contentUrl` does). Same token, no new route or access rule.
4. The bridge posts `{ type: 'ag:page', file }` on load. The viewer accepts it only from its own frame (`event.source`) and only when `file` is in `pages` (`parsePageMessage`); otherwise ignored.
5. Version switch reloads the page → back to Start (unchanged). Comments already carry `file`.
6. Docs: one line in `docs/user/using.md`.

## Left out
`?page=` deep links; labels from each page's first heading.
