# Review fixes 2026-11-28

Findings from the 2026-11-28 code review (security, data layer, interface/ops). Items in [backlog](../backlog.md) under "Review 2026-11-28". One commit per group; all three DB suites before DB changes; tick backlog in the same commit.

## 1. Staged upload blob claim (P1, security)
- [x] `upload_received` table (`0021`, not a JSON column: concurrent PUTs) filled by `putUploadFile` (insertIfAbsent).
- [x] `claimUpload` accepts a sha only if received or in `knownSizes(target)`; bytes length must equal declared size.
- [x] Test: declare a foreign sha, skip PUT, commit → "not uploaded yet".

## 2. Single-user mode port (P1, security)
- [x] Probe both the APP_URL port and `PORT` (no mismatch refusal: `next start -p` can leave a stale `PORT`, which would refuse a safe setup; a forwarder in front of a 0.0.0.0 listener is caught by the probe itself).
- [x] Docs: Host-rewriting tunnels defeat the check.

## 3. Search memory (P1)
- [x] Non-ASCII queries: SQL `LIKE` on the longest ASCII word run (`asciiRun`), JS re-checks; no run → chunks of 50 rows dropped as read.

## 4. storeFiles concurrency (P1)
- [x] `mapLimit` (`src/lib/concurrency.ts`, 16 in flight); staged commit passes `sha256` with the bytes, so `storeFiles` doesn't re-PUT (the upload keeps them from GC until the version commits).

## 5. MCP output size (P1)
- [x] `read_artifact_file` `max_bytes` (default 200 KB, text cut on a character boundary) + `offset`, `truncated`, `next_offset`, `size`.
- [x] `get_artifact` reads the entry only when text; `entry_text` capped (`entry_truncated`).
- [x] `limit`/`offset` on `list_artifacts`, `list_projects` (default 200), `list_versions`, `list_comments` (100); arrays stay arrays (no breaking change), the "more" note is a second block like the feedback hint.
- [x] Compact JSON (`ag` pretty-prints). Described shared params. CLI flags, docs, SKILL.md, version pins (2026-11-28).

## 6. Data hygiene (P2/P3)
- [x] GC: `pruneSessions` (absolute or idle expiry), `pruneAuthTokens`. `0022`: `rate_hits(at)`, `login_attempts(created_at)`, `audit_events(actor_id, at)`, `sessions(expires_at)` (checked on a MariaDB upgrade from 0021 in a fresh process). `startsWith` for the audit group filter and `pruneOauth`. GC purge: `lockRow` + re-check `deleted_at` in the transaction.

## 7. Dispatch scaling (P2)
- [x] `artifactsAtLeast` (access.ts: batch `roleAtLeast(effectiveRole)` across entities; `ownedArtifacts` now uses it; test checks it against `effectiveRole` for every role/token kind).
- [x] `claimableRows`: reads queued dispatches first (pages of 200, ≤ 10), batch-authorizes editor; feeds `claimableFeedback` and FIFO `claimDispatch`.
## 8. S3 GC race (P2)
- [x] Re-checking references before the DELETE alone leaves a gap (put before DELETE, commit after the check). Protocol instead: GC marks (`blob_deletions`, `0023`), re-checks, keeps bytes, deletes, re-checks, writes back if used; publishers re-write marked contents after commit (`keepStored`). Only for `racyDelete` stores (S3); local disk and Azure delete atomically. Both orders tested; each half mutation-checked.
## 9. CLI robustness (P2)
- [x] `--timeout` / `AG_TIMEOUT` (default 120 s) on MCP calls and upload PUTs; clear "timed out" message.
- [x] Files carry raw `data`; `wire()` base64-encodes only inline requests (a staged upload never holds a base64 copy); directory reads 16 at a time.
- [x] Upload errors print the server's message, not `[object Object]`.
## 10. Image / Helm / CI (P2)
- [x] Next wrote revalidated prerenders under `.next/server/route-cache` (found by running e2e on a read-only tree: 92 EACCES). `isrFlushToDisk: false`; app files root-owned; Helm `readOnlyRootFilesystem: true` (`/tmp` emptyDir was already there). e2e now always runs read-only and fails on EACCES/EROFS (checked both ways). No Docker on the dev host: the image itself is built by CI.
- [x] CI: `timeout-minutes` (30/30/90, runs take ~9/3.5 min), image `needs: [test, test-mysql]`, build.yml 90; dev compose Postgres pinned (tested).
## 11. Small hardening (P2/P3): action logging, download CSP, reset revokes tokens, CONTENT_DOMAIN check
- [x] `ctx.log.error({ err: e })` in server actions (stack kept).
- [x] Download route: `content-security-policy: sandbox; default-src 'none'` (route test added).
- [x] Every completed reset revokes API tokens (audit `tokensRevoked`). **Changes an earlier ruling** (test "a reset on an already verified account keeps its API tokens"): identities are still kept there; tokens now go.
- [x] `contentDomainProblem`: refuses equal / parent / child of the app host at start (localhost and IPs exempt); siblings under one registrable domain need the public suffix list, so docs only.
## 12. Tests and code health (P3)
- [x] `cli-watch`: waits on the CLI's output (it printed after the DB showed v2 — the MySQL flake), burst checked by content, settle = 3× a 250 ms quiet; 6/6 runs incl. under CPU load.
- [x] Lock tests: `untilBlockedOrDone` (pg_stat_activity on Postgres; own process list on MySQL, no PROCESS privilege) instead of 150 ms sleeps; detects the block in ~110–170 ms.
- [x] e2e: token dialog waits for the refresh ("revoked" row) instead of 500 ms; new: staged upload over raw PUT + diff page, dispatch round trip (panel → claim → done), OAuth consent → code → token → /mcp. 12/12, twice.

- [x] `src/web/actions/` (shared, content, sharing, account; `index.ts` keeps every `@/web/actions` import working); `useLivePulse` out of `comments.tsx`, with an in-flight guard.
- [x] MCP server version from package.json; `capabilities.tools` = `FAMILIES` whose tools/params are registered (adds `staged_upload`, `paged_lists`, `partial_reads`).

## Review notes
- Verification (2026-11-28, dev host): typecheck, lint, `pnpm test` / `test:pg` / `test:mysql` (MariaDB 11.8) all green; `pnpm build && pnpm e2e` 12/12 on a read-only app tree; `pnpm audit --prod` clean. Not run here: Docker image build, Helm render (no docker/helm on the host) — CI covers both.
- Every fix with a regression test; the security fix (1) and the S3 race (8) were mutation-checked (test fails without the fix).
- Behaviour changes to know: replies are compact JSON; lists cut at 200/100 with a "More results" block; `read_artifact_file` returns ≤ 200 KB per call; a password reset revokes API tokens; `CONTENT_DOMAIN` equal to / inside / around the app host refuses to start.
- Found along the way: the MySQL test helper leaked every pooled database (vitest ends workers without `beforeExit`), which made information_schema slow and `migrate is idempotent` time out; Next wrote revalidated prerenders under `.next/server` at runtime.
