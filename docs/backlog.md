# ArtifactGate — full backlog (2026-11-19)

Every known open item, prioritised. Roadmap and history: [roadmap.md](roadmap.md). Tick items in the same commit as the work.

Sources: gap analysis vs plannotator/artifact-server v0.1.2 (`~/Project/open-source/artifact-server`), our spec §11 (post-v1 TODO), roadmap Phase 7, known bugs, deferred review minors. Vendor-locked items from upstream are listed last and excluded (free/open stack rule).

Priority: **P1** = needed to run it for real / users will hit it soon · **P2** = clear value, upstream has it · **P3** = nice to have.

## 1. Ship (Phase 7, unfinished)
- [x] P1 Health + readiness endpoints — done 2026-11-19 (branch ship-basics) (`/health`, `/ready`), graceful SIGTERM drain (upstream has both)
- [x] P1 Multi-arch Docker image — done 2026-11-19 (must include `docs/`, `cli/`, `skills/`, mermaid bundle), compose file (SQLite) + compose (Postgres)
- [x] P1 Rate limits — done 2026-11-19 (login, MCP, downloads, `/auth/login/*` DB writes)
- [x] P1 CI (lint, typecheck, both test suites, build) — first run green 2026-11-19 (run 44446867363: test 5.1 min, image 3.3 min; ghcr.io/marvello/artifactgate:latest + sha-28e65dc), dependency audit
- [x] P2 k8s manifests / Helm chart (homelab k3s): `deploy/helm/artifactgate` (one Recreate replica, probes, kept PVC, Secret or existingSecret, app + wildcard content Ingress, Postgres/S3 options, values schema); plain manifests via `helm template`
- [x] P2 Playwright e2e smoke (sign-in, publish, view, comment, link): `pnpm e2e`, in CI after the build; also checks the main pages at 375 px
- [x] P2 Backup/restore scripts (DB + STORAGE_PATH) — done 2026-11-21: `admin backup/restore`, `scripts/backup.sh` / `restore.sh` (compose scripts syntax-checked only: no Docker here)
- [x] P3 Image SBOM (SPDX) + SLSA provenance attached by the build, checked in CI
- [ ] P3 Signed image (cosign): skipped for now (owner, 2026-11-21) — keyless would write the private repo's name to the public Sigstore log; a key pair needs COSIGN_PRIVATE_KEY + COSIGN_PASSWORD secrets

- Ship-basics review minors (deferred 2026-11-19; fixed 2026-11-20 on `fix/ops-bugs` except the first): ~~MCP auth check/count straddle an await~~ (in-flight lookups count once an IP has a failure; thrown lookups release); ~~pnpm version in Dockerfile + postgres CI digest not under Dependabot~~ (Dockerfile reads `packageManager`, Dependabot npm, `tests/ci.test.ts` ties CI's postgres to compose); ~~runner label ubuntu-24.04~~ (ubuntu-26.04, GA 2026-09-17); ~~rate-limited SSO start shows raw JSON~~ (redirect to `/login?error=rate_limited`); ~~/readyz has no DB timeout and doesn't log failures~~ (2 s per check, warn log); ~~pg pool has no 'error' handler~~ (logged, reconnects). Still open by design: shared NAT behind one bad-token agent blocks that IP (documented).

## 2. Gaps vs the original (they have, we don't)

### Agent integration
- [x] P1 **Send feedback to the agent**: "Send to agent" on threads → dispatch queue the agent picks up (`0010_feedback_dispatches`, timed claim leases, cancel/undo, viewer inline disclosure UI, `list_dispatches` / `claim_dispatch` / `complete_dispatch` MCP tools, `ag inbox` / `claim` / `done` CLI, plus pending dispatch nudges in `get_artifact` & `list_comments`; done 2026-11-20).
- [x] P2 More MCP tools — done 2026-11-21: `diff_versions`, `delete_artifact`, `get_comment` / `edit_comment` / `delete_comment`, `create_project`, `capabilities` (+ `ag diff`, `delete`, `thread`, `edit-comment`, `delete-comment`, `project create`, `capabilities`); earlier: `list_versions`, `restore_version`, project rename/archive
- [x] P2 Optimistic concurrency on update (`expected_version`: refuse if someone published in between) — done 2026-11-20 (version-tools)
- [x] P2 Large uploads: staged upload (`begin_upload` → raw `PUT /api/uploads/<id>/files/<sha256>` or `upload_file` → `commit_upload`; sha256 per file, idempotency key, only missing contents sent; `ag` uses it over 4 MB)
- [x] P2 MCP OAuth 2.1 (protected-resource metadata, dynamic client registration) so agents log in without pasting tokens (our §11)
- [x] P2 CLI: `ag login` (browser sign-in via loopback + PKCE → 90-day token, OS keychain with `--keychain`, named profiles), `ag logout`/`profiles`, `ag connect/doctor <claude|codex|cursor>` register and check the MCP entry
- [ ] P3 Agent presence (avatar with activity state)
- [ ] P3 WebMCP tools in the viewer (browser agents)
- [ ] P3 Tool-result nudges (tell the agent about queued feedback in any tool reply)

### Artifacts
- [x] P1 **More formats**: images, PDF, audio/video (native browser view), any other file as download — done 2026-11-21 (`feat/file-types`: kind `file`, design `docs/specs/2026-11-21-file-types-design.md`)
- [x] P2 Download a version (single file raw, multi-file as ZIP) — done 2026-11-20 (version-tools)
- [x] P2 Restore an old version as current ("Make current" = new version with old content) — done 2026-11-20 (version-tools)
- [x] P2 File-level diff for multi-file versions: added / removed / renamed / changed, binary size + hash — done 2026-11-20 (version-tools)
- [ ] P1 **Data files readable by artifact JS** (needed for daily reports: HTML + JS that loads a data file updated each day): content runs sandboxed with an opaque `null` origin and `src/content/serve.ts` sends no CORS header, so `fetch('data.json')` is blocked; only `<script src="data.js">` works today. Add `access-control-allow-origin: *` on non-HTML content responses (the URL already carries the access token) + test; document the data-file pattern in `docs/user/` and the skill.
- [ ] P1 **Partial update** (same daily-report case): `update_artifact` / `ag update` / `begin_upload` replace the whole file set, so a daily job must declare every file each time and keep a full local copy (staged uploads already skip contents the server has, but `ag` only stages over 4 MB). Add a mode that lists only changed files (and deletions) and carries the rest over from the current version's blobs, still through `insertVersion` with `expected_version`. Update MCP tools (`update_artifact`, `begin_upload`), `ag`, `tests/cli.test.ts`, `docs/user/cli.md`, `docs/user/agents.md`, `skills/artifactgate/SKILL.md`.
- [ ] P3 Manifest hardening: reject case- and Unicode-normalisation path collisions
- [ ] P3 Linked local files (watch a local file, capture as version) — local installs only

### Viewer / collaboration
- [x] P2 Comment drafts survive reload — done 2026-11-21 (`DraftTextarea`, localStorage per artifact/thread, 14 days)
- [x] P2 Live comment updates (polling) while the page is open — done 2026-11-21 (pulse endpoint every 20 s while visible and active; refresh only on comment changes; new versions announced, page pinned to its version; polling never extends the session)
- [x] P2 Per-artifact activity tab (who published/commented/resolved) — done 2026-11-21 (`/e/<entity>/a/<artifact>/activity`, `listActivity`)
- [x] P2 Point/region comments on images: anchor `{file, region: {x, y, w, h}}` (fractions; point = w = h = 0) on raster images, numbered pins in the image viewer, MCP + `ag comment --region`
- [x] P3 Bulk resolve comments: **Resolve all** in the panel, MCP `resolve_comments`, `ag resolve <artifact_id> --all` (bulk *delete* left out on purpose)
- [x] P3 Light/dark toggle: Theme (System / Light / Dark) in the account menu, remembered per browser
- [x] P3 Pages menu: `?page=` deep links (address follows the open page), labels from each page's first heading
- [x] P2 Pages menu for multi-file artifacts (navigate between `.md`/`.html` pages, back to Start) — done 2026-11-19

### Sharing / auth / organisation
- [x] P2 Share a single artifact inside a project (role = max of project/artifact; project hidden from artifact-only users) — done 2026-11-19 (merged)
- [x] P2 Project rename, archive/unarchive — done 2026-11-20 (archived = hidden + read-only; MCP/CLI too)
- [x] P2 Browse: filter "has open comments", sort by latest comment — done 2026-11-20
- [x] P2 Service accounts (API keys not tied to a person), key rotate; tokens narrowed to one project in the UI — done 2026-11-21 (migration `0012`, `src/domain/service-accounts.ts`, `rotateApiToken`, entity settings section, token "Limit to" project)
- [ ] P3 Public read-only links (unlisted, noindex, current version; admin switch + "make all private") — our spec said skip; revisit only if wanted
- [ ] P3 Local single-user mode (no login on loopback)

### Ops
- [x] P2 S3-compatible storage driver (`STORAGE_DRIVER=s3`: plain fetch + SigV4, no SDK; MinIO, AWS, Garage, R2, …)
- [ ] P3 GCS, Azure Blob storage drivers (our §11)
- [x] P2 Integrity check command (every version file's blob present + hash ok), support bundle — done 2026-11-21: `admin check [--fast]`, `admin support-bundle`
- [x] P3 OpenTelemetry traces/metrics: OTLP/HTTP when `OTEL_EXPORTER_OTLP_ENDPOINT` is set; Next/HTTP/Postgres spans, MCP tool spans, app counters; tokens and query strings scrubbed before export

## 3. Our own post-v1 list (spec §11, not in upstream)
- [ ] P3 MySQL / MariaDB / SQL Server / Oracle adapters
- [ ] P3 Git export of artifact history (free alternative to upstream's Cloudflare Artifacts mirror)
- [ ] P3 Per-view audit / view analytics
- [ ] P3 Multi-replica: leader-locked jobs (gc, group sync, docs seed), shared rate limiter
- [ ] P3 Per-entity custom sign-in providers
- [x] P3 TOTP 2FA for password accounts: authenticator app (QR), recovery codes, code step after the password, admin reset

## 4. Known bugs
- [x] P1 **group-sync timestamp tie** (fixed 2026-11-19 on branch fix-group-sync-tie: start time bumped past stored rows; deterministic test): two syncs in the same millisecond → `checked_at < startedAt` misses stale rows; stale group role can survive (`src/jobs/group-sync.ts:144,148`); also the flaky test
- [x] P1 **Postgres READ COMMITTED login admission race** (fixed 2026-11-20: row lock in rule 4 + mid-transaction commit retry guard in `src/auth/admission.ts`; deterministic interleaving tests in `tests/admission.test.ts`): concurrent first logins of one invited identity could see `!known` in rule 1 then see the winner's committed user/accepted invite in rules 4–5 and return `link_required`/`denied`.
- [x] P2 `.gitignore` `.env*` also ignores `.env.example` (add `!.env.example`); `.env.example` not checked against docs/admin/configuration.md — done 2026-11-20: `!.env.example` was already in `.gitignore`; `tests/docs.test.ts` now checks every env var the app reads is documented and `.env.example` lists only real ones
- [ ] P2 Phase 5 Google groups never tested against a real Workspace

## 5. Deferred review minors (grouped; details in [roadmap.md](roadmap.md) reviews)
- Auth/sign-in — fixed 2026-11-20 (`fix/auth-bugs`): ~~logout has no Origin check~~; ~~login while signed in doesn't revoke old session~~; ~~JWKS refetched per login~~ (keys cached per issuer); ~~RFC 9207 `iss` check~~ (openid-client enforces it; now tested); ~~IdP issuer not unique / slash variants~~; ~~updateIdp validation~~; ~~IdP secret can't be cleared~~ ("Remove the secret"); ~~decryptSecret tag/IV length~~ (already enforced + tested); ~~invite page reflects `?error=` text~~ (already fixed codes); ~~last-admin/owner checks without row locks~~ (`lockRow`, deterministic Postgres tests); ~~self-deactivation / last instance admin guard~~
- Tokens — fixed 2026-11-20 (`fix/data-bugs`): ~~createTokenAction unrelated entityId~~ (domain check from the audit fixes); ~~throttle `last_used_at` writes~~ (once a minute). Tokens narrowed to one project in the UI moves to §2 Service accounts.
- Invites/sharing — fixed 2026-11-20: ~~artifact invites survive a move~~ (by design since artifact shares: invites follow the artifact like its shares); ~~purged artifacts leave invite rows~~; ~~expired invites shown as Pending~~; ~~instance admin not entity member treated as external at accept~~ (`isInsider`, also for invite create + direct share)
- Content/viewer — fixed 2026-11-20: ~~`<a download>` links handed to sibling lookup~~; ~~extra `version_files` query per page~~ (file lists cached per immutable version); ~~link resolver loads more than needed~~ (one slug lookup); ~~`%2F` decodes to `/`~~ (bridge decodes per segment, content route keeps `%2F` in the name); ~~comments panel flicker on wide screens~~ (auto mode hides via CSS, checked by typecheck/lint only, no browser here). Accepted by design: artifact JS can forge the pending selection (inert: the user sees it before posting).
- Tags — fixed 2026-11-20 (`fix/misc-bugs`): ~~concurrent renames → 500~~ (Conflict); ~~publish + tags not atomic~~ (tag names/count checked before publishing); ~~collaborators can confirm guessed tag names~~ (audit fix); ~~huge IN-lists~~ (shared `inChunks` in `src/db/chunks.ts`); ~~checkbox ids with spaces~~
- Built-in docs — fixed 2026-11-20: ~~orphan entity on crash/race~~ (the run records the slug it is about to use; only that SYSTEM-created entity is adopted after a crash); ~~builtin shares unaudited~~ (`share.builtin`); ~~deactivated system user logs an error each start~~; ~~last-admin on built-in entity untested~~
- CLI — fixed 2026-11-20: ~~symlinks skipped silently~~ (reported on stderr, still never followed); ~~stack traces on local I/O errors~~; ~~help "([] clears)"~~; ~~`--quote ""` drops anchor~~ (refused)
- Versions / archive / share / sidebar leftovers (roadmap review notes) — fixed 2026-11-20 (`fix/ui-2`): ~~web Make current not rate-limited~~ (same budget as MCP); ~~ZIP deflates compressed files and runs sync on the request thread, no download limiter~~ (stored as-is, zlib thread pool, 30/min per user); ~~non-numeric `?v=` downloads latest~~ (404); ~~Content-Disposition safe only for `[a-z0-9-]` slugs~~ (RFC 5987); ~~rename pairing uses localeCompare~~; ~~Make-current confirm styled destructive~~; ~~archive race windows on Postgres~~ (project row locked in publish / version / move-in / archive; deterministic test); ~~`setProjectArchived` reads state outside its txn~~; ~~Home "Shared with you", Library, omni-search list archived projects unflagged~~ (flagged "archived"); ~~role change for an unverified password-only member creates an invite~~ (by user id); ~~Copy-link timer not cleared~~; ~~sidebar: focus not moved on toggle, overlay survives resize, `guide-old` sorts between `guide` and `guide/sub`, no Escape~~. Sidebar/Copy-link changes checked by typecheck/lint only (no browser here).
- Passwords + sign-in leftovers (roadmap review notes) — fixed 2026-11-20 (`fix/auth-2`): ~~M1 login success clears per-IP counter~~; ~~M2 change/reset don't map PepperMissingError~~ (clear message, no 500); ~~M3 reset doesn't clear lockout~~; ~~M4 change/set doesn't kill outstanding reset links~~; ~~M5 reset budget can be burned by others~~ (3/h per email+IP, 10/h per email); ~~login form clears email after a failed try~~ (`KeepInput`); ~~callback non-LoginError → 500 without clearing ag_login~~; ~~OIDC_ISSUER not validated at config load~~; ~~entity name length unbounded~~ (100); ~~rule-4 bind lacks identity.linked audit~~; ~~group sync / docs seeding never start if the DB isn't ready at boot~~ (retried every 30 s). Accepted: invite token sits in `login_attempts.return_to` for at most 10 min (row deleted on use).
- Misc — fixed 2026-11-20: ~~slug race → internal_error~~ (publish/create-project retry on a unique violation); ~~create-entity CLI not atomic~~ (admin user + entity + membership in one transaction; web form adds an existing admin in the entity's transaction); ~~GC stat→rm race~~ (`deleteIfStale`: move aside, re-check mtime, put back); ~~listDeletedArtifacts N queries~~ (`ownedArtifacts` batch check, tested against `effectiveRole`); ~~vitest.config ESM warning~~ (`vitest.config.mts`); ~~fsync blobs~~ (file + folder fsync before/after the rename). ~~375px layout never checked~~ (e2e: the top bar overflowed by 118 px on phones; fixed: logo only, account icon).

## 6. Upstream features we won't copy (vendor-locked)
WorkOS AuthKit login/OAuth · Cloudflare Workers/D1/R2 deploy · Cloudflare Artifacts git mirror · Cloudflare Access as IdP · AWS/GCP Pulumi stacks (a generic Helm chart covers them) · Claude Code Channels bridge (research preview) · Astro marketing site on Cloudflare

## What we have that upstream doesn't (for context)
Markdown rendering + Mermaid, print/present, entities with per-project roles and external collaborators, Google Workspace groups/domains, email+password, tags with all/any filter, content search (⌘K), audit log UI + CSV, links between artifacts, built-in user/admin guides, dependency-free `ag` CLI.
