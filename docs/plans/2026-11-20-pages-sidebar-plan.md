# Pages sidebar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Replace the viewer's Pages dropdown with a left sidebar + floating reopen button.
**Spec:** `docs/specs/2026-11-20-pages-sidebar-design.md`

## Global Constraints
- No new dependency. Client-only change; no domain/DB change.
- Frame messages stay validated by `parsePageMessage` and accepted only from `frameWindow()`.
- `localStorage` access wrapped in try/catch; page works without it.

## Review Focus
1. Server render vs client (hydration): initial render must not depend on `window`/`localStorage` → use `useSyncExternalStore` for width (server snapshot = closed) like `CommentsProvider`.
2. cacheComponents `<Activity>`: effects re-run on reveal → listeners idempotent, cleaned up.
3. Nested folders (`a/b/c.md`) and root files sorted after folder files by `listPages` → grouping must keep root pages together, entry first.
4. Narrow screen: overlay closes on pick and on backdrop click; never traps the frame.
5. Keyboard: real `<button>`s, `aria-label` on icon-only hide button, `aria-current` on the current page.

### Task 1: `groupPages` helper
**Files:** `src/web/pages.ts`, `tests/pages.test.ts`
**Produces:** `type PageEntry = { kind: 'folder'; folder: string } | { kind: 'page'; path: string; label: string; nested: boolean }`; `groupPages(pages: string[], entry: string): PageEntry[]` — root pages first in input order (entry first), then one `folder` entry per directory (sorted) followed by its pages; page label = file name without extension, `Start` for the entry.
- [ ] Test `groups pages under folder headings, root pages first`: input `['index.md','a/c.html','b.md','guide/setup.md','guide/deploy.md','x/y/z.md']` → `[page index.md 'Start', page b.md 'b', folder 'a', page a/c.html 'c' nested, folder 'guide', page guide/deploy.md 'deploy', page guide/setup.md 'setup', folder 'x/y', page x/y/z.md 'z']`. Run → FAIL. Implement. Run → PASS. Commit `feat(viewer): group pages by folder`.

### Task 2: `PagesSidebar` replaces `PagesMenu`
**Files:** `src/web/viewer-chrome.tsx` (remove `PagesMenu`, add `PagesSidebar({ pages, frameSrc })`), `src/web/comments.tsx` (`ViewerBody` gains optional `pages?: string[]`, renders `<PagesSidebar key={version} …/>` as first child of its flex row when `pages.length > 1`), `src/app/e/[entity]/a/[artifact]/page.tsx` (drop toolbar `PagesMenu`, pass `pages`), `docs/user/using.md`, `CLAUDE.md` (Pages menu line).
- [ ] Implement per spec; open = stored choice ?? wide (`(min-width: 768px)`); toggle writes `localStorage['ag:pages-open']`.
- [ ] `pnpm typecheck && pnpm lint && pnpm vitest run tests/pages.test.ts tests/viewer-data.test.ts` → clean/PASS.
- [ ] Live Chrome check on the built-in User guide: open/hide/reopen, page click + in-frame link updates highlight, reload keeps choice, 390 px width overlay closes on pick, single-file artifact shows nothing.
- [ ] Commit `feat(viewer): pages sidebar replaces the pages menu`.

### Task 3: Wrap-up
- [ ] `pnpm test` (SQLite) green; roadmap entry + backlog n/a; commit `docs: pages sidebar`.
