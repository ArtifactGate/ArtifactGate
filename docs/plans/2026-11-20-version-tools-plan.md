# Version tools Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restore an old version as current, download a version (raw / ZIP), rename + binary detail in diffs, `expected_version` on update, MCP `list_versions`.

**Architecture:** All logic in `src/domain/` (`artifacts.ts`, `diff.ts`) plus a dependency-free zip writer in `src/content/zip.ts`; web (route + server action + buttons), MCP and CLI stay thin.

**Tech Stack:** Next.js App Router, Kysely (SQLite + Postgres), Vitest, Node 26 `zlib.deflateRawSync` / `zlib.crc32`.

**Spec:** `docs/specs/2026-11-20-version-tools-design.md`

## Global Constraints
- No new runtime dependency. No DB migration (restore = a normal version row + `version_files` rows reusing the same `blob_sha256`).
- Every query works on both dialects; run `pnpm test` and `pnpm test:pg` before the final commit.
- Access via `requireRole` / `getArtifact` only; no access → `NotFound`, never a leak.
- Restore message exactly `Restored from v<N>`. Conflict message: `artifact is at v<current>, not v<expected>` (`Conflict`, code `conflict`).
- Download filenames: `<artifact-slug>-v<N>.<ext of the single file>` or `<artifact-slug>-v<N>.zip`.
- MCP tool change → update `cli/ag.mjs`, `tests/cli.test.ts`, `docs/user/cli.md`, `docs/user/agents.md`, `skills/artifactgate/SKILL.md` (CLAUDE.md rule).

## Review Focus
1. Restoring the version that is already current → `InvalidInput('v<N> is already the current version')`, no new version (Task 1 test).
2. Concurrent update with stale `expected_version` while another update commits → exactly one wins; the check runs after the row lock inside the transaction (Task 1 test: two parallel `updateArtifact` with `expectedVersion: 1`, one fulfils, one rejects `Conflict`).
3. Two files with identical content (same sha) removed+added in one diff → renamed pairing is one-to-one in path order, no file appears twice (Task 2 test).
4. ZIP with nested paths (`assets/a.css`) and non-ASCII names opens with `unzip -t` and keeps the folders (Task 3 test sets the UTF-8 flag, bit 11).
5. Download / restore of a deleted artifact, or by a stranger → 404 / `NotFound`; restore by a viewer → `Forbidden` (whatever `requireRole` throws today) (Tasks 1, 3 tests).

---

### Task 1: Domain — restore, expected version, list versions

**Files:**
- Modify: `src/domain/artifacts.ts` (`updateArtifact` ~98-119)
- Test: `tests/artifacts.test.ts` (new `describe('version tools')`)

**Interfaces:**
- Produces:
  - `updateArtifact(ctx, actor, { artifactId, files, message?, expectedVersion?: number }): Promise<Version>`
  - `restoreVersion(ctx, actor, { artifactId: string; version: number; expectedVersion?: number }): Promise<Version>` — editor+
  - `listVersions(ctx, actor, { artifactId }): Promise<{ number: number; created_at: string; author: string; message: string | null; files: number }[]>` — viewer+, newest first
- Internal: one private helper `insertVersion(ctx, actor, { artifactId, entityId, files: {path, sha256, size, contentType}[], bodyText, message, expectedVersion, auditMeta })` holding the transaction (row-lock touch → max → expected check → inserts → current → search index → audit). `updateArtifact` and `restoreVersion` both call it.

- [ ] **Step 1: Failing tests** in `tests/artifacts.test.ts`:
  - `restoreVersion creates v3 with v1's files and message "Restored from v1"`: publish v1 (index + css), update v2 (index only); restore 1 → `version.number === 3`, `text(id,'index.html')` equals v1 content, `getArtifact` files list = `['index.html','style.css']`, `version.message === 'Restored from v1'`, blob dir file count unchanged by the restore.
  - `restore of the current version is refused`: `rejects.toThrow(InvalidInput)`, version count stays 2.
  - `restore needs editor; strangers get NotFound`: viewer `v` → `Forbidden`; `stranger` → `NotFound`; missing version 9 → `NotFound`.
  - `restore updates the search index`: after restore, `searchArtifactBodies` (or the existing search helper used in tests) finds v1 text, not v2-only text.
  - `expectedVersion mismatch → Conflict naming current`: `updateArtifact(..., expectedVersion: 1)` when at v2 → `rejects.toThrow('artifact is at v2, not v1')`; matching `expectedVersion: 2` succeeds.
  - `parallel updates with the same expectedVersion: one wins`: `Promise.allSettled` of two updates with `expectedVersion: 1` → one fulfilled, one rejected `Conflict`; versions = 2.
  - `listVersions newest first with author and file counts`; stranger → `NotFound`.
- [ ] **Step 2:** `pnpm vitest run tests/artifacts.test.ts` → new tests FAIL (not exported).
- [ ] **Step 3:** Implement as per Interfaces. Restore reads source rows from `version_files` (no blob re-read except for `extractSearchText`, which needs the decoded text of `.html/.md/.txt` files — read those blobs via `ctx.blobs.get`). Audit `artifact.versioned` with `metadata: { version, files, restored_from: N }`. `listVersions` access via `getArtifact`; move the query out of `loadViewer` (`src/content/viewer.ts:24`) and call `listVersions` there instead.
- [ ] **Step 4:** `pnpm vitest run tests/artifacts.test.ts tests/viewer-data.test.ts` → PASS.
- [ ] **Step 5:** Commit `feat(versions): restore as current, expected version, list versions`.

### Task 2: Diff — renamed files, binary size + hash

**Files:**
- Modify: `src/domain/diff.ts`, `src/app/e/[entity]/a/[artifact]/diff/page.tsx`
- Test: `tests/diff.test.ts`

**Interfaces:**
- Produces: `FileDiff.status` adds `'renamed'`; new optional fields `fromPath?: string`, `fromSize?: number`, `toSize?: number`, `fromSha?: string`, `toSha?: string` (12 hex chars). Size/sha set for kinds `binary`, `image`, `too_large` on whichever sides exist.

- [ ] **Step 1: Failing tests**:
  - `same content at a new path is renamed`: v1 `old.css='a{}'`, v2 `new.css='a{}'` → one entry `{ path:'new.css', fromPath:'old.css', status:'renamed' }`, no `removed`/`added` for either.
  - `identical-content pairs match one-to-one in path order`: v1 `a.txt=''`, `b.txt=''`; v2 `c.txt=''` → `c.txt` renamed from `a.txt`, `b.txt` removed.
  - `binary changed carries sizes and short hashes`: `logo.png` v1→v2 has `fromSize:5, toSize:5`, `fromSha`/`toSha` length 12 and different.
- [ ] **Step 2:** `pnpm vitest run tests/diff.test.ts` → FAIL.
- [ ] **Step 3:** After building per-path entries, pair `removed`×`added` by equal sha (iterate removed in path order, take first unused added). Page: `STATUS_VARIANT.renamed = 'secondary'`; list shows `old → new`; for binary/image/too_large sections show `12.3 KB · 1a2b3c4d5e6f → …`. A renamed file is "changed" for the counts header.
- [ ] **Step 4:** `pnpm vitest run tests/diff.test.ts tests/diff-format.test.ts` → PASS; `pnpm typecheck`.
- [ ] **Step 5:** Commit `feat(diff): renamed files, binary size and hash`.

### Task 3: Download a version (zip writer + route)

**Files:**
- Create: `src/content/zip.ts`, `src/app/e/[entity]/a/[artifact]/download/route.ts`
- Modify: `src/domain/artifacts.ts` (add `downloadVersion`)
- Test: `tests/zip.test.ts`, `tests/artifacts.test.ts`

**Interfaces:**
- Produces:
  - `zip(files: { path: string; bytes: Uint8Array; mtime?: Date }[]): Uint8Array` — local headers + central directory + EOCD, deflate (method 8), CRC via `zlib.crc32`, general-purpose flag bit 11 (UTF-8 names). No zip64 (upload cap keeps us far below 4 GB).
  - `downloadVersion(ctx, actor, { artifactId, version?: number }): Promise<{ filename: string; contentType: string; bytes: Uint8Array }>` — viewer+ via `getArtifact`.
- Route `GET /e/[entity]/a/[artifact]/download?v=N`: `requireUser(returnTo)` → `artifactIdBySlug` → `downloadVersion` (NotFound → 404 text). Headers like `src/app/downloads/[file]/route.ts`: `content-disposition: attachment; filename="<name>"`, `x-content-type-options: nosniff`, `cache-control: private, no-store`. Touch the request first (`void req.url`) per the Cache Components rule.

- [ ] **Step 1: Failing tests**:
  - `tests/zip.test.ts`: zip `index.html`, `assets/a.css`, `ünï.md` → write to a temp file, `execFileSync('unzip', ['-t', f])` exits 0; `unzip -Z1` lists exactly those 3 names; `unzip -p f assets/a.css` returns the bytes. Skip with `it.skipIf(!hasUnzip)` if `unzip` missing.
  - `tests/artifacts.test.ts`: single-file markdown artifact slug `notes` v1 → `{ filename:'notes-v1.md', contentType: 'text/markdown…', bytes = file }`; html with css v2 → `filename:'<slug>-v2.zip'`, `contentType:'application/zip'`; `version: 1` picks v1; stranger and deleted artifact → `NotFound`.
- [ ] **Step 2:** `pnpm vitest run tests/zip.test.ts tests/artifacts.test.ts` → FAIL.
- [ ] **Step 3:** Implement `zip.ts`, `downloadVersion`, the route.
- [ ] **Step 4:** Tests PASS; `pnpm typecheck && pnpm lint`; `pnpm build` (no env) still succeeds.
- [ ] **Step 5:** Commit `feat(versions): download a version as file or zip`.

### Task 4: Web — Download + Make current buttons

**Files:**
- Modify: `src/web/actions.ts` (add `restoreVersionAction` + `restoreVersionForm`), `src/app/e/[entity]/a/[artifact]/page.tsx` (version bar ~72-90)
- Test: `tests/web-actions.test.ts`

**Interfaces:**
- Consumes: `restoreVersion` (Task 1).
- Produces: `restoreVersionAction: Core<Version>` reading `artifactId`, `version` (int) from FormData; `restoreVersionForm` → `{ ok: 'Restored as v<N>.' }` then client navigates to latest (redirect to `artifactPath` without `?v`).

- [ ] **Step 1: Failing test** in `tests/web-actions.test.ts` following the existing pattern: editor restores v1 → new current version has v1 files; viewer → error state, no new version.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Page: `Download` button (`<a href={`${self}/download?v=${version.number}`} download>`, `DownloadIcon`) always; `Make current` (`ActionForm` with confirm text `Publish v<N>'s content as a new version?`, `RotateCcwIcon`) only when `role` is editor/owner and `version.number !== latest`.
- [ ] **Step 4:** Tests PASS. Live check in Chrome (`pnpm dev` + stub IdP): view old version → Make current → lands on new latest with old content; Download on single-file + multi-file artifacts saves the file / a ZIP that opens; viewer account sees Download but not Make current.
- [ ] **Step 5:** Commit `feat(web): download and make-current buttons`.

### Task 5: MCP + CLI + docs + skill

**Files:**
- Modify: `src/mcp/server.ts`, `cli/ag.mjs`, `docs/user/cli.md`, `docs/user/agents.md`, `skills/artifactgate/SKILL.md`, user guide page about viewing versions (`docs/user/` — find the viewer/versions page)
- Test: `tests/mcp.test.ts`, `tests/cli.test.ts`

**Interfaces:**
- MCP: `list_versions({ artifact_id })` → `[{ version, created_at, author, message, files }]`; `restore_version({ artifact_id, version, expected_version? })` → `{ artifact_id, version, url }` (uses `publishAllowed()` like update); `update_artifact` gains `expected_version?: number` (int ≥1). Conflict surfaces as `conflict: artifact is at v2, not v1` via existing `run`.
- CLI: `ag versions <artifact_id>`, `ag restore <artifact_id> <version> [--expect N]`, `ag update <id> <file|dir> [-m msg] [--expect N]`; help text lines added.

- [ ] **Step 1: Failing tests**: `mcp.test.ts` tool-name list adds `list_versions`, `restore_version`; restore round trip; `update_artifact` with stale `expected_version` returns `isError` text starting `conflict:`. `cli.test.ts`: `versions`, `restore`, `update --expect` map to the right tool calls/args; bad `--expect x` → usage error.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement tools, CLI, docs (tool table rows, CLI reference, skill: "pass expected_version when updating something others edit; on `conflict`, re-read then retry"; user guide: Download + Make current).
- [ ] **Step 4:** `pnpm vitest run tests/mcp.test.ts tests/cli.test.ts tests/docs.test.ts` → PASS.
- [ ] **Step 5:** Commit `feat(mcp): list_versions, restore_version, expected_version`.

### Task 6: Wrap-up

- [ ] `pnpm test` and `docker compose -f docker-compose.dev.yml up -d && pnpm test:pg` → green (note the known group-sync flake if it shows).
- [ ] `pnpm typecheck && pnpm lint && pnpm build`.
- [ ] Tick backlog §2 items (download, restore, file-level diff, `expected_version`; "version list, restore" part of More MCP tools), roadmap "Next" line + new done entry + Review section; CLAUDE.md note (zip writer, restore = new version, download route). Commit `docs: version tools merged`.
