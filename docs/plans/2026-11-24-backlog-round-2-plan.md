# Backlog round 2

Order (from the owner): #2 lower-case paths → #13 MySQL/MariaDB → #11 GCS/Azure storage → #3 + #8 linked local files + single-user mode → #6 queued-feedback hints → #14 Git export. One commit per item, CI green before the next.

## Backlog edit (with #13)
- [x] "MySQL / MariaDB / SQL Server / Oracle" → "MySQL / MariaDB" (SQL Server and Oracle dropped: not open source).

## #2 Lower-case paths
- [x] `normalizeFilePath` lower-cases and NFC-normalises every path on publish/update/staged upload (`Data.json` and `data.json` become one path; duplicates after folding → `InvalidInput`).
- [x] Content host: a requested path is folded the same way before lookup; old versions (immutable, may hold capitals) fall back to an exact match first, so their links keep working.
- [x] Partial `remove` and `read_artifact_file` fold too. `file` artifacts: the file name is lower-cased as well (download name follows).
- [x] Tests, docs (`using.md`, SKILL.md + version bump).

## #13 MySQL / MariaDB
- [x] `DB_DIALECT=mysql` (one dialect: MySQL 8.0+ and MariaDB 10.11+), Kysely `MysqlDialect` + `mysql2` (MIT).
- [x] Every query made portable: `onConflict` → a helper choosing `onDuplicateKeyUpdate` on MySQL; no `RETURNING` on MySQL paths; `lockRow` = `FOR UPDATE` (same as Postgres); text key columns get explicit lengths in migrations where MySQL needs them for indexes.
- [x] `pnpm test:mysql` on a local MariaDB (apt) + CI service job (mysql:8 and mariadb:11); backup/restore via `mysqldump`/`mysql` with the connection in env; docs + Helm values.

Notes: RETURNING removed everywhere (`claimRow`, `insertIfAbsent`); LIKE escape `!` (`likeContains`); found and fixed an order-dependent invite acceptance (`acceptInvitesForEmail`: share invites before entity ones). Postgres-only race tests now also run on MySQL.

## #11 GCS / Azure Blob
- [x] GCS: its S3-compatible XML API with HMAC keys through the existing S3 driver (no new code path); test + admin docs (endpoint, path-style).
- [x] Azure Blob: `STORAGE_DRIVER=azure`, plain `fetch` + Shared Key signing (no SDK), same interface as the S3 store (put/get/has/deleteIfStale/list); tested against Azurite (open-source emulator) and a fake like `fake-s3.ts`.

## #3 + #8 Linked local files + single-user mode
- [x] Single-user mode (`SINGLE_USER_EMAIL`): loopback-only config, Host check, and a self-connect check that the port isn't reachable on other addresses (the app can't see `next start`'s bind address); a normal session cookie, tokens still needed for MCP/`ag`.
- [x] `ag watch <artifact_id> <file|dir>`: watches the files and publishes a partial update (changed/removed files only) after a short quiet period; one version per burst of saves; works against any server, not just local.
- [x] Tests, docs (admin: single-user; user: `ag watch`), SKILL.md bump.

## #6 Queued feedback in tool replies
- [x] Every successful MCP tool reply (except the dispatch tools and capabilities) gets a second text block when queued feedback exists that the agent could claim (editor+, write token); 30 s cache per user; `ag` prints it on stderr. A second block, not a `pending_feedback` field: list tools return arrays, and clients parse the first block as the result.
- [x] Tests, `agents.md`, SKILL.md bump.

## #14 Git export
- [x] `GET /api/artifacts/<id>/git-export` (viewer+, bearer token; like the upload PUT): a `git fast-import` stream, one commit per version (author, date, message, files), built on the fly from blobs.
- [x] `ag export <artifact_id> <dir>` → `git init` + `git fast-import` (needs `git` on the machine).
- [x] Tests (real `git`: fast-import, log, tags, renames, `fsck --strict`), docs, SKILL.md bump.

## Verify (each item)
typecheck, lint, `pnpm test`, `pnpm test:pg` (+ `pnpm test:mysql` from #13 on), build + e2e, CI green after push.

## Review
- #2, #13 (+ MySQL 8 foreign-key fix), #11, #3+#8, #6, #14 done; all three DB suites green locally; Azure checked against real Azurite, Helm with helm 4.3.2, single-user mode checked live (127.0.0.1 signs in, 0.0.0.0 refused).
- #11 and #3+#8 shipped as one commit (they share config/docs files).
