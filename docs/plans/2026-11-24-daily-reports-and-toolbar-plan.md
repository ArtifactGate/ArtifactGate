# Daily reports (data fetch, partial update) + viewer toolbar collapse

Backlog items: P1 `fetch()` of data files, P1 Partial update, P2 Artifact toolbar collapse.

## 1. `fetch()` of data files
- [x] `src/content/serve.ts`: non-HTML site files get `access-control-allow-origin: *` (sandboxed pages run with origin `null`, so a sibling `data.json` is cross-origin). HTML pages don't. The token in the path is the only credential; no cookies are involved.
- [x] Test in `tests/content-serve.test.ts`.

## 2. Partial update
Semantics: `partial: true` = the new version starts from the current version's files; the sent files replace or add paths; `remove: [paths]` drops paths. The entry-file / one-file rules are checked on the merged result.
- [x] Domain `updateArtifact({ partial, remove })`: decode sent files without the shape check; read the base version's files; merge; check shape; search text from sent + kept text files; `insertVersion` refuses if the base moved (retried automatically when no `expectedVersion` was given). `remove` without `partial`, unknown remove path, path both sent and removed, or nothing to change → `InvalidInput`.
- [x] MCP `update_artifact`: `partial`, `remove`; files/content optional when only removing.
- [x] Staged: `begin_upload` with `artifact_id` takes `partial` + `remove` (shape check deferred to commit).
- [x] CLI `ag update <id> [file|dir] --partial [--remove path]…`: with `--partial` a single file is sent under its own name.
- [x] Docs: `docs/user/cli.md`, `docs/user/agents.md`, `skills/artifactgate/SKILL.md`; tests in `tests/artifacts.test.ts` (domain) and `tests/uploads.test.ts` (MCP, staged, `ag update --partial`).

## 3. Toolbar collapse (`src/web/viewer-chrome.tsx`)
- [x] Starts collapsed.
- [x] Collapsed = a slim strip in the toolbar's place with a labelled "Show toolbar" button (no floating icon-only button).
- [x] Hide button labelled "Hide toolbar", at the top-right of the title row (the strip's "Show toolbar" sits in the same spot).
- [x] Remember the choice per browser (`localStorage['ag:toolbar-open']`, like `ag:pages-open`); scrolling down inside the artifact still tucks it away, but scrolling to the top only reopens it if the reader had it open.

## 4. Client versions (follow-up)
- [x] `ag.mjs` `VERSION` and `SKILL.md` `metadata.version` (date); server reads them (`clientVersions`) into `capabilities.clients`.
- [x] `ag version`, `ag doctor` check; the skill tells the user once when a newer one exists.
- [x] `tests/client-versions.test.ts` pins each file's sha256 to its version: a change without a bump fails.

## Verify
`pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm test:pg`, `pnpm build && pnpm e2e`, CI green after push.

## Review
- SQLite and Postgres suites green (817 / 822 passed), typecheck + lint clean.
- `pnpm build` / `pnpm e2e` could not run locally: the sandbox has no DNS (Google Fonts fetch at build). Left to CI.
- The collapsed strip keeps **Comments** (open-thread count stays visible; the e2e smoke clicks it).
