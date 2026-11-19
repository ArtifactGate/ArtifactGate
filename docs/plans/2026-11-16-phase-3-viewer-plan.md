# ArtifactGate Phase 3 — Viewer, Diff, Lifecycle Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Signed-in users open an artifact at `/a/<id>`, see it rendered safely from an isolated content host, switch versions, diff any two versions, and owners can delete/restore and move artifacts in or out of projects.

**Architecture:** One Next app answers two hosts. `src/proxy.ts` (Next 16's renamed middleware) routes by `Host`: `v-<versionId>.<CONTENT_DOMAIN>` → internal content route that serves blobs authorized by a path token; every other path on a content host → 404; content routes on the app host → 404. The viewer page on the app host embeds a sandboxed iframe. Diff is computed server-side and rendered as escaped text on the app origin.

**Tech Stack:** Phase 2 stack + `markdown-it@15` (markdown → HTML), `diff@9` (line diff).

**Spec:** `~/Project/ArtifactGate/docs/specs/2026-11-16-artifactgate-design.md` (§7.4, §7.5, §6 Artifact move rules, §7.7 soft delete). Branch `phase-3-viewer` stacked on `phase-2-login-users`.

## Global Constraints

- Content URL: `https://v-<versionId>.<CONTENT_DOMAIN>/t/<token>/<path>`; scheme follows `APP_URL` (http in dev). Dev default `CONTENT_DOMAIN=content.localhost` (Chrome/Firefox resolve `*.localhost`; Safari users set `CONTENT_DOMAIN` to a hosts-file or nip.io name — README notes it).
- Token = base64url(`exp`(unix seconds, 4 bytes) ‖ HMAC-SHA256(key, `versionId|userId|exp`) first 16 bytes) where key = HKDF(`APP_SECRET`, info `"artifactgate:content"`). TTL 12 h. Verified in constant time. Server also re-checks the user still has viewer+ on the artifact (so revocation applies on next request, not after 12 h).
- Content responses never set or read cookies. Headers: `Content-Type` from VersionFile, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: private, max-age=300`, `Content-Security-Policy: frame-ancestors <APP_ORIGIN>; base-uri 'none'; form-action 'none'` (artifact scripts/CDNs otherwise allowed — isolation comes from origin + sandbox).
- Viewer iframe: `sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"` — never `allow-same-origin`.
- Markdown: `markdown-it` with `html: false`, `linkify: true`; default `validateLink` (blocks `javascript:`/`vbscript:`/`data:` except images). Wrapped in a fixed HTML shell with a readable stylesheet (light/dark).
- Diff output rendered as React text nodes only (never `dangerouslySetInnerHTML`). Files >1 MB or binary → "too large / binary, open both versions".
- Soft delete: `deleted_at` set; restorable for 30 days by project owner/entity admin (loose: artifact owner/entity admin). GC purges after 30 days and removes unreferenced blobs older than 1 h (protects in-flight uploads).
- Move rules (spec §6): loose → project requires owner on artifact + editor on target project, same entity; drops artifact's share list. Project → loose requires owner on the project; creator becomes owner (if creator inactive, the mover becomes owner).

## Review Focus

1. Token for version A used on host `v-<B>` → 404; token minted for user who later lost access → 404 on next request. Test in Task 1.
2. Content host request for `/a/<id>`, `/admin`, `/mcp`, `/auth/*` → 404 (app never served on content origin). App host request to `/_content/...` → 404. Test in Task 2.
3. Path in content URL with `..`, encoded `%2e%2e`, or a file not in the version → 404, never a filesystem read outside the version's file list. Test in Task 2.
4. Markdown containing `<script>`, `[x](javascript:alert(1))`, raw HTML → rendered inert. Test in Task 3.
5. Deleted artifact: MCP get/list and viewer return NotFound; restore after 30 days → NotFound; GC never deletes a blob still referenced by any version (including other artifacts). Test in Task 5.

---

### Task 1: Content tokens

**Files:** Create `src/content/token.ts`; Test `tests/content-token.test.ts`

**Interfaces:**
- `mintContentToken(appSecret, { versionId, userId, ttlSeconds?: number, now?: number }): string`
- `verifyContentToken(appSecret, token, { versionId, now?: number }): { userId: string } | null` — format base64url(`exp(4) ‖ userIdLen(1) ‖ userId ‖ mac(16)`), mac over `versionId|userId|exp`.
- `contentUrl(config, { versionId, token, path }): string`.

- [ ] **Step 1: Failing tests** — `roundtrip returns userId`; `other versionId → null`; `expired → null`; `bit-flipped mac → null`; `truncated/garbage → null`; `contentUrl builds v-<id>.<domain>/t/<token>/<path> with APP_URL scheme and port`.
- [ ] **Step 2–4:** Fail → implement → pass.
- [ ] **Step 5:** Commit `feat: version-scoped content tokens`.

### Task 2: Content host routing + file serving

**Files:** Create `src/proxy.ts`, `src/content/serve.ts`, `src/app/_content/[versionId]/[token]/[...path]/route.ts`; Test `tests/content-serve.test.ts`, `tests/proxy.test.ts`

**Interfaces:**
- `classifyHost(config, host: string): { kind: 'app' } | { kind: 'content'; versionId: string } | { kind: 'unknown' }` (host compared case-insensitively, port ignored; versionId must be a UUID).
- `proxy(req)`: content host + path `/t/<token>/<rest>` → `NextResponse.rewrite('/_content/<versionId>/<token>/<rest>')`; content host anything else → 404; app host path starting `/_content` → 404; `unknown` host → 404 in production, pass-through in dev (`NODE_ENV !== 'production'`).
- `serveContentFile(ctx, { versionId, token, path }): Promise<Response>` — verify token → resolve version → `effectiveRole(viewer)` for token's user on the artifact → `normalizeFilePath(path)` → lookup VersionFile → blob; directory-ish path (`''` or ends with `/`) maps to entry file; markdown entry served via Task 3 renderer as HTML. All failures → identical 404 body.

- [ ] **Step 1: Failing tests** — classifyHost table; serve: `valid token serves bytes with headers (nosniff, no-referrer, CSP frame-ancestors=APP origin, no Set-Cookie)`; `token for other version → 404`; `user lost access → 404`; `deleted artifact → 404`; `../ and %2e%2e paths → 404`; `missing file → 404`; `root path serves index.html`.
- [ ] **Step 2–4:** Fail → implement → pass both dialects.
- [ ] **Step 5:** Commit `feat: isolated content host`.

### Task 3: Markdown rendering

**Files:** Create `src/content/markdown.ts`; Test `tests/markdown.test.ts`

**Interfaces:** `renderMarkdownPage(md: string, title: string): string` (full HTML document; title escaped).

- [ ] **Step 1: Failing tests** — `renders headings/lists/tables/code`; `<script> in source appears escaped`; `javascript: link not rendered as href`; `raw <img onerror> escaped`; `title with </title><script> escaped`.
- [ ] **Step 2–4:** Fail → implement → pass.
- [ ] **Step 5:** Commit `feat: safe markdown rendering`.

### Task 4: Viewer page + version switcher

**Files:** Create `src/app/a/[id]/page.tsx`, `src/app/a/[id]/viewer.css`; Modify `src/web/ui.tsx`; Test `tests/viewer-data.test.ts`

**Interfaces:**
- `loadViewer(ctx, actor, { artifactId, version? }): Promise<{ artifact; version; versions: { number; message; created_at; author }[]; breadcrumb: { entity; project? }; frameSrc: string; role: Role }>` (mints token for this user/version).
- Page: header (breadcrumb, title, kind badge, version `<select>` navigating `?v=N`, "Diff" link, "Copy link", "Open in new tab" = frameSrc, "Share" when owner), full-height iframe. Non-visible → Next `notFound()`.

- [ ] **Step 1: Failing tests** — `loadViewer returns versions newest first and frameSrc for requested version`; `stranger → NotFound`; `?v=99 → NotFound`.
- [ ] **Step 2–4:** Fail → implement → pass; build page.
- [ ] **Step 5:** Commit `feat: artifact viewer with version switcher`.

### Task 5: Diff

**Files:** Create `src/domain/diff.ts`, `src/app/a/[id]/diff/page.tsx`; Test `tests/diff.test.ts`

**Interfaces:**
- `diffVersions(ctx, actor, { artifactId, from: number, to: number }): Promise<{ files: Array<{ path; status: 'added'|'removed'|'changed'|'same'; kind: 'text'|'image'|'binary'|'too_large'; hunks?: Array<{ type: 'add'|'del'|'ctx'; lines: string[] }>; fromSrc?: string; toSrc?: string }> }>` — compares by sha first (same sha → `same`, no diff work); text via `diffLines`; context collapsed to 3 lines around changes; images → content URLs for both sides.
- Page `/a/<id>/diff?from=&to=` (defaults: previous vs current), unified / side-by-side toggle (`?view=split`), file list with status badges, "same" files collapsed.

- [ ] **Step 1: Failing tests** — `added/removed/changed/same classification`; `identical sha skips diff`; `line hunks for small change with 3-line context`; `>1 MB → too_large`; `image → both srcs`; `from/to unknown → NotFound`.
- [ ] **Step 2–4:** Fail → implement → pass.
- [ ] **Step 5:** Commit `feat: version diff`.

### Task 6: Delete, restore, move, GC

**Files:** Modify `src/domain/artifacts.ts`, `src/storage/blob-store.ts`, `src/storage/local-blob-store.ts`, `scripts/admin.mts`; Create `src/jobs/gc.ts`, `src/instrumentation.ts`; Test `tests/lifecycle.test.ts`

**Interfaces:**
- `deleteArtifact(ctx, actor, id)`, `restoreArtifact(ctx, actor, id)` (≤30 days), `listDeletedArtifacts(ctx, actor, { entityId })` (entity admin or owner), `moveArtifact(ctx, actor, { artifactId, toProjectId: string | null })`.
- BlobStore gains `list(): AsyncIterable<{ sha: string; mtimeMs: number }>` and `delete(sha): Promise<void>`.
- `runGc(ctx, now = Date.now()): Promise<{ purgedArtifacts: number; deletedBlobs: number }>` — hard-delete artifacts with `deleted_at` older than 30 days (cascades versions/files/shares), then delete blobs not referenced by any `version_files.blob_sha256` and older than 1 h. Audit `gc.run` (system).
- `src/instrumentation.ts` `register()`: in Node runtime, `setInterval(runGc, 24h)` (unref'd). `ponytail:` in-process timer, single replica — leader lock if scaled out. CLI `pnpm admin gc`.
- UI: delete/restore buttons on viewer (owner), "Trash" section on `/e/[entity]` for entity admins, "Move to project…" select on viewer (owner).
- Audit: `artifact.deleted`, `artifact.restored`, `artifact.moved`, `artifact.purged`.

- [ ] **Step 1: Failing tests** — `delete hides from list/get/viewer`; `restore within 30 days works, after → NotFound`; `editor cannot delete (Forbidden)`; `move loose→project drops own shares and adopts project access`; `move needs editor on target`; `move across entities → InvalidInput`; `project→loose makes creator owner`; `gc purges old deleted artifact and its unreferenced blobs, keeps blobs shared with live artifacts, keeps blobs newer than 1 h`.
- [ ] **Step 2–4:** Fail → implement → pass both dialects.
- [ ] **Step 5:** Commit `feat: delete, restore, move, garbage collection`.

### Task 7: Wrap-up

- [ ] **Step 1:** `pnpm lint && pnpm typecheck && pnpm test && pnpm test:pg && pnpm build` green.
- [ ] **Step 2: Manual check** — `pnpm dev`, log in, publish HTML (with CSS + inline script) and Markdown via MCP, open `/a/<id>`: renders in iframe; DevTools: iframe origin `v-<id>.content.localhost`, no cookies on content requests; update twice → switcher + diff show changes; delete → gone; restore → back.
- [ ] **Step 3:** README (content domain + wildcard DNS/TLS requirement, Safari dev note), CLAUDE.md, todo.md review.
