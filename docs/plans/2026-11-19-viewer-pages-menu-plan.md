# Viewer pages menu — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Pages dropdown in the viewer toolbar for multi-file artifacts. **Spec:** `docs/specs/2026-11-19-viewer-pages-menu-design.md`

## Global Constraints
- Frame messages are untrusted: accept only from `frameWindow()`, validate shape and membership in `pages`.
- No new route; reuse `frameSrc` token. Iframe sandbox unchanged.

## Review Focus
- Artifact JS posts `ag:page` with a file not in the list / a non-string → ignored. → Task 1 test.
- Page path with spaces or sub-folder (`notes/Q4 plan.md`) → frame URL encodes per segment. → Task 1 test (`pageUrl`).
- Single-file artifact → no menu (`pages.length === 1`). → Task 1 test.
- HTML artifact with `css/app.css`, images → not listed. → Task 1 test.

---

### Task 1: Data, bridge message, pure helpers
**Files:** `src/web/pages.ts` (new), `src/content/viewer.ts`, `src/content/annotate.ts`; tests `tests/pages.test.ts` (new), `tests/viewer-data.test.ts`, `tests/annotate.test.ts`
**Produces:** `listPages(paths: string[], entry: string): string[]`, `pageLabel(path: string, entry: string): string`, `pageUrl(frameSrc: string, path: string): string`, `parsePageMessage(data: unknown, pages: string[]): string | null`; `ViewerData.pages`.
- [ ] Failing tests: `listPages(['b.md','css/x.css','index.md','a/c.html','img.png'],'index.md')` → `['index.md','a/c.html','b.md']`; `pageLabel('index.md','index.md')==='Start'`, `pageLabel('notes/q4.md',…)==='notes/q4'`; `pageUrl('https://v-1.c/t/tok/','notes/Q4 plan.md')==='https://v-1.c/t/tok/notes/Q4%20plan.md'`; `parsePageMessage({type:'ag:page',file:'b.md'},pages)==='b.md'`, unknown file / number / other type → null; `loadViewer(...).pages` equals `['index.html']` for a one-file artifact and lists both for a two-file one; annotator script contains `ag:page`.
- [ ] Run → FAIL. Implement. Bridge: `try{parent.postMessage({type:'ag:page',file:F},O)}catch(e){}` at script start.
- [ ] `pnpm test` PASS; commit `feat(viewer): page list + ag:page bridge message`.

### Task 2: Toolbar menu, docs
**Files:** `src/web/viewer-chrome.tsx` (`PagesMenu({ pages, frameSrc })`, DropdownMenu, `FileTextIcon`), `src/app/e/[entity]/a/[artifact]/page.tsx` (render next to Comments toggle when `v.pages.length > 1`), `docs/user/using.md`, `docs/roadmap.md`, `docs/backlog.md`, `CLAUDE.md` (Viewer section line)
- [ ] Implement: state `current` (init `pages[0]`), message listener with `parsePageMessage`, item click → `frameElement().src = pageUrl(frameSrc, p)`.
- [ ] `pnpm typecheck && pnpm lint && pnpm test` PASS; no-env `pnpm build` PASS; commit `feat(viewer): pages menu`.
