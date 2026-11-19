# ArtifactGate Phase 4 — Comments Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** People with commenter+ access discuss an artifact in threads, optionally pinned to a text selection inside the rendered artifact; agents read and answer those threads over MCP.

**Architecture:** Domain module `src/domain/comments.ts` (access via `requireRole`), one table. The content host injects a tiny inline script into HTML responses that reports text selections to the parent viewer via `postMessage` and can highlight/scroll to a quote on request. The viewer gets a collapsible comments panel (client component) fed by server data; mutations are server actions. MCP gets `list_comments`, `add_comment`, `reply_comment`, `resolve_comment`.

**Tech Stack:** existing (Next 16, Kysely pg+sqlite, shadcn/ui, markdown-it). Adds shadcn `textarea`, `sheet` (mobile panel), `scroll-area`.

**Spec:** `docs/specs/2026-11-16-artifactgate-design.md` §6 Comment, §7.6, §7.7 roles (commenter+ comments; owner/entity admin delete any).

## Global Constraints

- Dual dialect; portable types; NotFound-not-Forbidden; access via `src/domain/access.ts`.
- Roles: viewer reads threads; commenter/editor/owner create, reply, resolve/reopen; authors edit/delete their own; owner/entity admin delete any.
- Body: markdown, max 10 000 chars, rendered server-side with `markdown-it` (`html: false`, default `validateLink`), links get `rel="noopener noreferrer nofollow" target="_blank"`; tested against XSS payloads. Rendering on the app origin uses the sanitized HTML only.
- Anchor JSON `{ file, quote, prefix, suffix }`; `quote` 1–500 chars, prefix/suffix ≤ 64 chars; file must exist in that version.
- Deleting a root comment with replies soft-deletes it (body replaced by "deleted"), replies stay; a reply is hard-deleted.
- Resolve/reopen applies to root threads only.
- Selection messages from the iframe are untrusted: the viewer accepts them only when `event.source === iframe.contentWindow`, validates shape/lengths, and uses them only to prefill the anchor the user then submits (content origin is opaque under CSP sandbox, so `event.origin` is `"null"`).
- Every mutation audited (`comment.created`, `comment.edited`, `comment.deleted`, `comment.resolved`, `comment.reopened`).
- No em-dashes in UI copy.

## Review Focus

1. Viewer-only user posting via action or MCP → Forbidden; stranger → NotFound. Test in Task 2.
2. Comment body `<img src=x onerror=…>`, `[x](javascript:…)`, raw `<script>` → inert in rendered HTML. Test in Task 2.
3. Forged/oversized postMessage selection from artifact JS → ignored or clamped; never executed. Test in Task 4 (pure validator).
4. Thread on v1 whose quote no longer appears in v3 → shown on v3 marked "on v1"; still resolvable. Test in Task 2.
5. Deleted artifact → comments unreadable (NotFound) via UI and MCP. Test in Task 2.

---

### Task 1: Schema 0003_comments

**Files:** Create `src/db/migrations/0003_comments.ts`; Modify `src/db/types.ts`, `src/db/migrate.ts`; Test extend `tests/db.test.ts`.

**Interfaces:** table `comments(id, artifact_id → artifacts cascade, version_id → versions cascade, parent_id null → comments cascade, author_id → users, body text, anchor text null (JSON), resolved_at null, resolved_by null, edited_at null, deleted_at null, created_at)`; indexes `(artifact_id, created_at)`, `(parent_id)`.

- [ ] Failing test `comments cascade with artifact delete` → implement → pass both dialects → commit `feat: comments schema`.

### Task 2: Comments domain

**Files:** Create `src/domain/comments.ts`, `src/content/comment-markdown.ts`; Test `tests/comments.test.ts`, `tests/comment-markdown.test.ts`.

**Interfaces:**
- `type Anchor = { file: string; quote: string; prefix?: string; suffix?: string }`
- `addComment(ctx, actor, { artifactId, version?: number, body, anchor? }): Promise<CommentRow>` (commenter+; version defaults to current; anchor validated)
- `replyComment(ctx, actor, { commentId, body })` (commenter+; reply attaches to the root thread, never nests deeper)
- `editComment(ctx, actor, { commentId, body })` (author only), `deleteComment(ctx, actor, commentId)` (author, or owner/entity admin)
- `setResolved(ctx, actor, { commentId, resolved: boolean })` (commenter+, root only)
- `listThreads(ctx, actor, { artifactId, version?: number, unresolvedOnly?: boolean }): Promise<Thread[]>` where `Thread = { root: CommentView; replies: CommentView[]; onVersion: number; anchorFound: boolean | null }`, `CommentView = { id, author: { id, name }, bodyHtml, bodyText, anchor, createdAt, editedAt, resolvedAt, deleted, canEdit, canDelete }`. Threads from all versions ≤ the viewed version; `anchorFound` = quote present in that file of the viewed version (null if no anchor). Sorted: unresolved first, then by created_at.
- `renderCommentMarkdown(src): string` (sanitized HTML).

- [ ] Failing tests: role matrix (viewer reads/can't post, commenter posts, stranger NotFound); reply-to-reply attaches to root; edit only author; delete rules incl. soft-delete root with replies; resolve root only; carry-forward + `anchorFound` false when quote removed; anchor validation (unknown file, long quote); deleted artifact → NotFound; audit rows; markdown XSS table.
- [ ] Implement → pass both dialects → commit `feat: comments domain`.

### Task 3: MCP tools

**Files:** Modify `src/mcp/server.ts`; Test extend `tests/mcp.test.ts`.

**Interfaces:** `list_comments({ artifact_id, unresolved_only?, version? })` → threads with plain-text bodies, anchors, ids, `on_version`, `anchor_found`; `add_comment({ artifact_id, body, version?, anchor? })`; `reply_comment({ comment_id, body })`; `resolve_comment({ comment_id, resolved?: boolean = true })`. Read-scoped token → Forbidden on writes.

- [ ] Failing tests (list after UI-style add; reply; resolve; read token Forbidden) → implement → pass → commit `feat: comment MCP tools`.

### Task 4: Selection bridge on the content host

**Files:** Create `src/content/annotate.ts` (script source string + `injectAnnotator(html: string): string`) and `src/web/selection.ts` (pure `parseSelectionMessage(data: unknown): Anchor | null` used by the viewer); Modify `src/content/serve.ts` (inject into `text/html` responses only: before `</body>`, else appended); Test `tests/annotate.test.ts`.

**Behavior:** script (≈60 lines, no deps) on `mouseup`/`keyup` posts `{ type: 'ag:selection', file, quote, prefix, suffix }` (clamped) to `parent` with targetOrigin = app origin (embedded at inject time); clears with `{ type: 'ag:selection', quote: '' }`; listens for `{ type: 'ag:highlight', quote }` and scrolls to/highlights the first match (CSS Custom Highlight API when available, else `window.find`). `file` = the artifact-relative path being served.

- [ ] Failing tests: injection position (with/without `</body>`), not injected for css/js/images, script string contains the app origin; `parseSelectionMessage` rejects wrong type / non-strings / oversize and clamps prefix/suffix.
- [ ] Implement → pass → commit `feat: selection bridge for comment anchors`.

### Task 5: Viewer comments panel

**Files:** Create `src/web/comments-panel.tsx` (client), `src/web/comment-actions.ts` (server action cores + forms); Modify `src/app/a/[id]/page.tsx`; add shadcn `textarea`, `sheet`, `scroll-area`; Test `tests/comment-actions.test.ts`.

**UI:**
- Desktop: right-side panel (~360px) next to the iframe, toggled by a "Comments (n open)" button in the viewer toolbar; mobile: same content in a Sheet.
- Panel: "Open" / "Resolved" filter, threads (root + replies, author, relative date, rendered body, "on v1" badge when from an older version, "quote not in this version" note when `anchorFound === false`), click an anchored thread → `ag:highlight` to the iframe.
- New-comment box at top: when a selection message arrives, shows the quoted text with an × to drop it; textarea; "Comment" button (commenter+ only; viewers see "You have view-only access").
- Per comment: Reply, Edit (own), Delete (confirm dialog), Resolve/Reopen on root.
- Actions are thin cores over Task 2 (actor from session) and revalidate the viewer path.

- [ ] Failing tests for action cores (add with anchor JSON from form, reply, resolve toggle, viewer Forbidden) → implement panel → pass → `pnpm build` → manual check in Chrome on a production build: select text in the artifact → comment pinned → reload → click thread scrolls/highlights; resolve; reply; delete with confirm. Commit `feat: comments panel in viewer`.

### Task 6: Wrap-up

- [ ] Full gate: lint, typecheck, `pnpm test`, `pnpm test:pg`, build. README (comments + MCP tools), CLAUDE.md (comments notes), todo.md review.
