# More file types — design (2026-11-21)

Backlog §2 Artifacts (P1): images, PDF, audio/video in the browser's own viewers; any other file as a download. Static multi-page sites already work.

## Why
Agents produce screenshots, charts, PDFs, recordings and data files. Today an artifact must be an HTML or Markdown site, so these can only travel as an asset inside a page someone has to write first.

## Goals
1. Publish a single file of (almost) any type as an artifact: MCP, CLI and the existing upload path.
2. View it in place: images, audio and video in the sandboxed viewer frame; PDFs in the browser's PDF viewer; everything else as a download card.
3. Versions, diff (size + hash), download, comments panel, search (title), sharing, tags: unchanged and working.

Non-goals: image point/region comments (backlog P2, separate), thumbnails, transcoding, Office previews, staged large uploads (P2).

## Approaches
- **(a) One new kind `file`** whose single file is the entry; the viewer picks a renderer from the content type.
- (b) A kind per media family (`image`, `pdf`, `media`, …). More enum values everywhere for the same behaviour.
- **Chosen: (a).** The renderer is a function of the file's type, not of what the agent said; one kind keeps MCP/CLI/UI simple.

## Design
- **Kind** `file` (no migration: `artifacts.kind` is free text). A `file` artifact has exactly one file; its path is the entry. Update keeps the kind; a new version may change the file (and its type).
- **Allowed files** (`src/domain/paths.ts`): HTML/Markdown sites keep today's extension allow-list, widened with pdf, avif, ico, bmp, mp3, m4a, wav, ogg, opus, flac, mp4, webm, mov, csv, xml, yaml/yml, zip, and friends. A `file` artifact accepts **any** extension; unknown ones are `application/octet-stream`. Path rules (no `..`, control chars, …) still apply.
- **Renderers** (`fileView(contentType)` in `src/content/file-view.ts`):
  - `image/*` (not SVG), `audio/*`, `video/*` → content host serves a small generated wrapper page for the entry path `''` with `<img>` / `<audio controls>` / `<video controls>` pointing at the file (same token URL). It runs in the existing sandboxed iframe with the same CSP.
  - `image/svg+xml` → served as itself in the sandboxed frame (it's a document, as today in sites).
  - `application/pdf` → **exception to the sandbox rule**: browsers refuse to render PDFs in sandboxed frames (Chrome's viewer is blocked under both the iframe `sandbox` attribute and CSP `sandbox`). The viewer shows the PDF in an iframe **without** `sandbox`, pointing at the content-host file URL, and that response carries `Content-Security-Policy: frame-ancestors <app>` (no `sandbox`), `X-Content-Type-Options: nosniff`, `Content-Disposition: inline`. Safe because the content host is a separate origin with no cookies, the response is never HTML (type fixed by extension + nosniff), and only `.pdf` files of `file` artifacts get it.
  - anything else → no frame; the viewer shows a download card (name, type, size, Download button → existing `/download` route).
- **Viewer data**: `ViewerData.file?: { path, contentType, size, view: 'frame' | 'pdf' | 'download' }`; `ViewerBody` renders accordingly. Comments panel stays (whole-page threads; quote anchors only where there is text).
- **Search**: title only for `file` (text types `.txt/.csv/.md` keep body text via the existing extractor).
- **MCP** `publish_artifact`: `kind` enum gains `file`; for a single `content`/`files[0]` with any extension. `update_artifact` unchanged.
- **CLI** `ag publish <file>`: a single file that isn't `.html/.md/.txt` publishes as kind `file` (base64) instead of refusing.
- **Web**: kind icon for `file` (by type: image/film/music/file); Library/browse/search show it.
- **Docs**: user guide (what can be published, how each type shows), agents tool table, SKILL.md, CLI docs; CLAUDE.md viewer section notes the PDF exception.

## Tests
Path rules per kind; publish/update `file` artifacts (any extension, exactly one file); content host: wrapper page for image/audio/video, PDF headers without sandbox only for `file` PDFs, HTML sites unchanged; `fileView` mapping; MCP + CLI publish of a PNG/PDF/ZIP; search ignores binary bodies.
