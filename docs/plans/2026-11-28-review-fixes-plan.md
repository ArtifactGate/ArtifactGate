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
- [ ] Non-ASCII queries: SQL `LIKE` on the query as is (lower case; DB-side case folding varies, JS re-checks) OR on longest ASCII run; rows bounded.

## 4. storeFiles concurrency (P1)
- [ ] `mapLimit` helper (16); staged commit refreshes instead of re-PUT.

## 5. MCP output size (P1)
- [ ] `read_artifact_file` `max_bytes` (default 256 KB text / refuse binary above it with a hint) + `offset`, `truncated`, `size`.
- [ ] `get_artifact` reads the entry only when text; `entry_text` capped.
- [ ] `limit`/`cursor` on `list_artifacts`, `list_versions`, `list_comments`, `list_projects`.
- [ ] Compact JSON. CLI, docs, SKILL.md, version pins.

## 6. Data hygiene (P2/P3)
- [ ] GC: sessions, auth_tokens. Migration: indexes. Audit `likePrefix`; `pruneOauth` exact case. GC purge re-check.

## 7. Dispatch scaling (P2)
## 8. S3 GC race (P2)
## 9. CLI robustness (P2)
## 10. Image / Helm / CI (P2)
## 11. Small hardening (P2/P3): action logging, download CSP, reset revokes tokens, CONTENT_DOMAIN check
## 12. Tests and code health (P3)

## Review notes
