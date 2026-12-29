# Workflow lessons

- 2026-11-17: Owner found plaintext API token still visible after navigating away and back. Cause: Next 16 `cacheComponents` keeps pages in hidden `<Activity>` with state. Rule: any one-time secret in client state must be cleared on hide/unmount; test secrets with Back + in-app link, not just the create flow.
- 2026-11-20: User answered "1" to a two-option question where I'd recommended the second; I took the first and was corrected (wanted Native). Rule: on a bare number/ambiguous answer that contradicts my recommendation, confirm in one line before acting.

## 2026-11-23 — Too wordy
- User: replies/backlog text too long. Keep answers + written items short: one line per point, no restating context, no file-by-file lists unless asked.

## 2026-12-18 — ran one test file, pushed, CI went red
- Watermark row split broke `tests/content-serve.test.ts`; only `viewer-data.test.ts` was run before commit.
- Rule: before any commit, run the full `pnpm test` (plus `pnpm test:pg` / `test:mysql` for DB changes), never just the file I edited. Grep tests for the strings/helpers I changed.
