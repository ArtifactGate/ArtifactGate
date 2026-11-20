# Version tools — design (approved 2026-11-20)

Backlog §2 Artifacts (P2: download, restore, file-level diff) + Agent integration (P2: `expected_version`, version list MCP tool).

## Why
Versions are immutable and kept, but users can only look at them. They can't roll back, take a copy out, or see renames/binary changes in a diff, and two agents updating the same artifact silently overwrite each other.

## Goals
1. **Make current** — restore an old version as a *new* version with the old content (history is never rewritten).
2. **Download** a version — single-file version raw, multi-file version as ZIP.
3. **File-level diff** — detect `renamed` (same sha, different path) and show size + short sha for binary files.
4. **Optimistic concurrency** — `expected_version` on update refuses if someone published in between.
5. **MCP `list_versions`** — agents need version numbers to restore/diff.

Non-goals: deleting single versions, branching, content-level rename detection (similar-but-edited files), ZIP upload.

## Approaches
- ZIP: (a) add a dependency (archiver/fflate/jszip), (b) hand-written writer on Node built-ins `zlib.deflateRawSync` + `zlib.crc32` (~40 lines). **Chosen: (b)** — free-stack, no dependency for a few lines; artifacts are small (upload cap), so build in memory.
- Restore: (a) flip `current_version_id` back, (b) new version copying old file rows. **Chosen: (b)** — the backlog wording; keeps "latest = current" true everywhere (search index, comments carry-forward, MCP latest) and is audited as a normal version.

## Design
- **Domain** `src/domain/artifacts.ts`:
  - `restoreVersion(ctx, actor, { artifactId, version })` — editor; reads source version's `version_files`, inserts new version (same blobs, no re-upload) with message `Restored from vN`, updates current + search index; audit `artifact.versioned` with `restored_from`. Shares the insert path with `updateArtifact` (one internal helper), so the row-lock/gapless numbering stays in one place.
  - `updateArtifact` gains `expectedVersion?: number`; checked *inside* the transaction after the row lock; mismatch → new `Conflict` error (`code: 'conflict'`, message names the current version). Restore also accepts `expectedVersion`.
  - `listVersions(ctx, actor, { artifactId })` — viewer; number, created_at, author name, message, file count. Reuse whatever `loadViewer` already queries if possible.
- **Download** — route `GET /e/[entity]/a/[artifact]/download?v=N` (session, viewer+, NotFound on no access). One file → raw bytes, `Content-Disposition: attachment; filename="<slug>-vN.<ext>"`. Several → `<slug>-vN.zip`. Zip writer in `src/content/zip.ts` (stored entries for already-compressed types is optional; deflate everything is fine). Audit `artifact.downloaded`? — **builder's call**: no audit (viewing isn't audited either). Rate limit: reuse the downloads limit if one fits.
- **Diff** `src/domain/diff.ts`: after pairing by path, match each `removed` with an `added` of equal sha → one `renamed` entry (`path` = new, `fromPath` = old). Binary/image/too_large entries carry `fromSize/toSize` and `fromSha/toSha` (first 12 hex). Diff page shows the renamed badge `old → new` and the size/hash line.
- **Web** — version bar on the artifact page: "Download" (always) and "Make current" (editor+, only when viewing a non-current version; server action, then redirect to latest).
- **MCP** — `list_versions`, `restore_version(artifact_id, version, expected_version?)`, `update_artifact` gains `expected_version`. Errors map `conflict` like other domain errors.
- **CLI** `cli/ag.mjs` — `ag versions <id>`, `ag restore <id> <version>`, `ag update … --expect N`. Per CLAUDE.md: update `tests/cli.test.ts`, `docs/user/cli.md`, `docs/user/agents.md` tool table, `skills/artifactgate/SKILL.md`, user docs for web buttons.

## Constraints
- Both dialects; portable types; no new columns needed (restore is a normal version).
- Access only via `src/domain/access.ts`; NotFound for non-members.
- No new runtime dependency.

## Left to the builder
Exact filename sanitising, zip deflate-vs-store per type, button placement details, error message wording.
