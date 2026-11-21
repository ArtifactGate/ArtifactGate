# ArtifactGate — roadmap

Shared project state: what is done, what is next, and the review notes for each piece of work. Details and every open item: [backlog.md](backlog.md). Plans: [plans/](plans/), designs: [specs/](specs/). Update this file in the same commit as the work it describes.

Spec: [`2026-11-16-artifactgate-design.md`](specs/2026-11-16-artifactgate-design.md) (approved 2026-11-16). Each phase = own plan in this folder, written when the previous phase ships. Each phase ends with working, tested software.

- [x] **Phase 1 — Core + MCP** ([`2026-11-16-phase-1-core-mcp-plan.md`](plans/2026-11-16-phase-1-core-mcp-plan.md)): repo, config, Kysely postgres/sqlite, local blob store, entities/projects/artifacts/versions, share roles + access checks, API tokens, audit writes, MCP publish/update/list/get, admin bootstrap CLI.
- [x] **Phase 2 — Login & users** ([`2026-11-16-phase-2-login-users-plan.md`](plans/2026-11-16-phase-2-login-users-plan.md)): openid-client, generic OIDC + Google IdP, (iss,sub) identities, admission rules, bootstrap admin, linked accounts page, invites (entity/project/artifact), entity + sharing admin UI, token UI with MCP config snippets.
- [x] **Phase 3 — Viewer** ([`2026-11-16-phase-3-viewer-plan.md`](plans/2026-11-16-phase-3-viewer-plan.md)): content host (`v-<id>.CONTENT_DOMAIN/t/<token>/…`), markdown render+sanitize, sandboxed iframe viewer, version switcher, diff tab, soft delete/restore + blob GC, move artifact in/out of project.
- [x] **Phase 4 — Comments**: threads, text-quote anchors via postMessage, carry-forward, resolve; MCP list/reply/resolve.
- [x] **Phase 5 — Google group sync** ([`2026-11-18-phase-5-group-sync-plan.md`](plans/2026-11-18-phase-5-group-sync-plan.md), built 2026-11-18, merged to main; not yet tested against a real Workspace — see backlog): Directory API (hasMember + members.list nested expand), group grants at entity/project/artifact scope, linked domains, 15-min sync, never mass-revoke on error.
- [x] **Phase 6 — Tags & browsing**: entity tags, tag CRUD/merge, entity home list with all/any filter, search, "Shared with me", MCP tag tools.
- [x] **Phase 7a — Audit UI** ([`2026-11-17-phase-7a-audit-ui-plan.md`](plans/2026-11-17-phase-7a-audit-ui-plan.md), done 2026-11-17): audit viewer w/ filters + CSV, retention prune.
- [x] **Phase 7b — Ship basics** ([`2026-11-19-ship-basics-plan.md`](plans/2026-11-19-ship-basics-plan.md), merged 2026-11-19, `28e65dc`): `/healthz` + `/readyz`, in-memory rate limits (MCP bad tokens/IP, per token, publish/user, SSO starts/IP), Node 26.13.1 LTS, Docker image (236 MB, amd64+arm64, built natively then assembled per arch), compose (SQLite + Postgres override), GitHub Actions CI (first run green: tests 5.1 min, image 3.3 min → `ghcr.io/marvello/artifactgate:latest`), Dependabot.
- [ ] **Phase 7c — Rest of ship**: k8s manifests / Helm (homelab k3s), Playwright e2e smoke, backup/restore scripts, signed image + SBOM (P3). See [`backlog.md`](backlog.md) §1.
- [x] **Password login** ([`2026-11-17-password-login-plan.md`](plans/2026-11-17-password-login-plan.md), built 2026-11-18, merged to main): email + password (bcrypt cost 12 over HMAC-SHA256 pepper, versioned for rotation), invite-only account creation, change/forgot/reset/verify, login throttle (5 fails → 15 min, per email + IP), SMTP mail (`SMTP_URL`, `MAIL_FROM`) with copy-a-link fallback, SSO ↔ password linking only for verified emails, app auto-creates data/storage dirs. TOTP 2FA later.
- [x] **Docs, CLI, agent skill** ([`2026-11-18-docs-cli-skill-plan.md`](plans/2026-11-18-docs-cli-skill-plan.md), design [`2026-11-18-docs-cli-skill-design.md`](specs/2026-11-18-docs-cli-skill-design.md), merged 2026-11-18): user guides in `docs/` (split into `docs/user` + `docs/admin` on 2026-11-19), slim README, `cli/ag.mjs` (MCP JSON-RPC client, no deps), `skills/artifactgate/SKILL.md`. GitHub Pages dropped: repo private.
- [x] **Mermaid in Markdown** ([`2026-11-19-markdown-mermaid-plan.md`](plans/2026-11-19-markdown-mermaid-plan.md), merged 2026-11-19): ```mermaid fences render as diagrams; mermaid@12.3.0 self-hosted at `/vendor/mermaid.js`.
- [x] **Built-in docs** ([`2026-11-19-builtin-docs-plan.md`](plans/2026-11-19-builtin-docs-plan.md), design [`2026-11-19-builtin-docs-design.md`](specs/2026-11-19-builtin-docs-design.md), merged 2026-11-19): guides seeded at startup into a built-in "ArtifactGate" entity — "How to use" (everyone) + "Admin guide" (instance admins); `/downloads/ag.mjs`, `/downloads/SKILL.md`.
- [x] **Links between artifacts** ([`2026-11-19-artifact-links-plan.md`](plans/2026-11-19-artifact-links-plan.md), design [`2026-11-19-artifact-links-design.md`](specs/2026-11-19-artifact-links-design.md), merged 2026-11-19): same-project links by slug, handed from the content bridge to the viewer.
- [x] **Fix: group-sync timestamp tie** (merged 2026-11-19, `28c54f0`): sync start strictly after stored rows; flaky group-sync tests fixed.
- [x] **Fix: Postgres READ COMMITTED login admission race** (2026-11-20): row-lock pre-provisioned users in rule 4 and retry on mid-transaction identity/user commits; deterministic interleaving tests.
- [x] **Artifact shares inside projects** ([`2026-11-19-artifact-shares-in-projects-plan.md`](plans/2026-11-19-artifact-shares-in-projects-plan.md), design [`2026-11-19-artifact-shares-in-projects-design.md`](specs/2026-11-19-artifact-shares-in-projects-design.md), merged 2026-11-19): Share on every artifact; role = max(project, artifact); project hidden from artifact-only users; moves keep shares. Comments panel stays closed when there are no comments.
- [x] **Viewer pages menu** ([`2026-11-19-viewer-pages-menu-plan.md`](plans/2026-11-19-viewer-pages-menu-plan.md), design [`2026-11-19-viewer-pages-menu-design.md`](specs/2026-11-19-viewer-pages-menu-design.md), 2026-11-19): Pages dropdown for multi-file artifacts (Start first), follows in-frame links; frame no longer reloads on refresh.

- [x] **Version tools** ([`2026-11-20-version-tools-plan.md`](plans/2026-11-20-version-tools-plan.md), design [`2026-11-20-version-tools-design.md`](specs/2026-11-20-version-tools-design.md), 2026-11-20): Make current (restore = new version "Restored from vN"), Download (single file raw / ZIP, no new dependency), diff shows renamed files + binary size/hash, `expected_version` on update/restore, MCP `list_versions` + `restore_version`, `ag versions` / `ag restore` / `--expect`.
- [x] **Pages sidebar** ([`2026-11-20-pages-sidebar-plan.md`](plans/2026-11-20-pages-sidebar-plan.md), design [`2026-11-20-pages-sidebar-design.md`](specs/2026-11-20-pages-sidebar-design.md), 2026-11-20): left sidebar replaces the Pages dropdown (folders grouped, current page highlighted), floating "Pages" button when hidden, choice remembered per browser, overlay on phones.
- [x] **Share dialog** ([`2026-11-20-share-dialog-plan.md`](plans/2026-11-20-share-dialog-plan.md), design [`2026-11-20-share-dialog-design.md`](specs/2026-11-20-share-dialog-design.md), 2026-11-20): Google-Drive-style dialog over artifact and project pages (intercepted `/share` route), roles save on change, Copy link inside; read-only for non-owners; direct `/share` keeps the full page.
- [x] **Milestone 1 — Agent feedback dispatch queue** ([`2026-11-20-feedback-dispatch-plan.md`](plans/2026-11-20-feedback-dispatch-plan.md), 2026-11-20): **Send to agent** / **Send open to agent** on threads with notes + cancel, timed claim leases, `list_dispatches` / `claim_dispatch` / `complete_dispatch` MCP tools, `ag inbox` / `claim` / `done`, and pending counts in `get_artifact` + `list_comments`.
- [x] **Project rename/archive + browse by comments** ([`2026-11-20-projects-and-browse-plan.md`](plans/2026-11-20-projects-and-browse-plan.md), design [`2026-11-20-projects-and-browse-design.md`](specs/2026-11-20-projects-and-browse-design.md), 2026-11-20): owners rename (slug kept) and archive projects (hidden from the entity list, no new artifacts/versions/moves-in, migration `0011`); entity page chips for open comments, latest-comment sort, archived; MCP `rename_project`, `archive_project`, `unarchive_project`, `list_projects include_archived`.

- [x] **Bug sweep** (2026-11-20/21, branches `fix/ops-bugs`, `fix/auth-bugs`, `fix/data-bugs`, `fix/misc-bugs`, `fix/docs-review`, `fix/misc-2`, `fix/auth-2`, `fix/ui-2`): every open bug in the backlog — Postgres pool errors, readiness timeouts, logout origin check, JWKS cache, last-admin/owner row locks, token last-used throttling, slug races, atomic entity creation, blob store fsync and GC races, password flow hardening, download/ZIP fixes, archived-project guards, sidebar focus. See the backlog's bug section.
- [x] **More file types** ([design](specs/2026-11-21-file-types-design.md), 2026-11-21): kind `file` — images, audio, video and PDFs in the viewer, other files as a download card; `ag publish <any file>`.
- [x] **Ops tools** (2026-11-21, `feat/ops-tools`): `admin check` (integrity of stored files), `support-bundle`, `backup` / `restore` (SQLite `VACUUM INTO`, Postgres `pg_dump`), compose wrappers `scripts/backup.sh` / `restore.sh`.
- [x] **More MCP tools** (2026-11-21, `feat/mcp-tools`): `diff_versions`, `delete_artifact`, `get_comment` / `edit_comment` / `delete_comment`, `create_project`, `capabilities`; matching `ag` commands.
- [x] **Collaboration** (2026-11-21, `feat/collab`): artifact activity page, "vN is available" notice with version pin, per-user comment drafts (cleared on sign-out), polling stops after 30 min idle.
- [x] **Service accounts** (2026-11-21, `feat/service-accounts`, migration `0012`): entity-owned non-person accounts for CI/bots, tokens limited to the entity, token rotation; instance admins can lock them.
- [x] **Point/region comments on images** (2026-11-21, `feat/image-comments`): click or drag on an image artifact, numbered pins; MCP `region` anchors, `ag comment --region`.
- [x] **CLI sign-in and setup** (2026-11-21, `feat/cli-connect`, migration `0013`): `ag login` (browser, loopback + PKCE, 90-day token, OS keychain), named profiles, `ag logout` / `profiles`, `ag connect` / `doctor` for Claude Code, Codex, Cursor.
- [x] **S3-compatible storage** (2026-11-21, `feat/s3-storage`): `STORAGE_DRIVER=s3` over plain fetch + SigV4 (no SDK); readiness, GC and backup/restore through the bucket.
- [x] **Staged uploads** (2026-11-21, `feat/staged-uploads`, migration `0014`): `begin_upload` → raw `PUT /api/uploads/<id>/files/<sha256>` (or `upload_file`) → `commit_upload`; only changed files are sent; `ag` uses it above 4 MB.
- [x] **MCP OAuth 2.1** (2026-11-21, `feat/mcp-oauth`, migration `0015`): discovery metadata, dynamic client registration, consent page, PKCE code flow, rotating refresh tokens; MCP clients connect with just the URL.

### Next (agreed order, details in [`backlog.md`](backlog.md))
- [x] **Helm chart** (2026-11-21, `feat/helm`): `deploy/helm/artifactgate`, rendered and linted in CI (`tests/helm.test.ts`; no helm on the dev host).
- [x] **Playwright e2e smoke** (2026-11-21, `feat/e2e`): `pnpm e2e` — MCP publish → OIDC sign-in → sandboxed view → comment → sibling link, plus a 375 px layout check that found the top bar overflowing on phones (fixed). Runs in CI after the build.
- [x] **Image SBOM + provenance** (2026-11-21): BuildKit attestations on every published image, verified in CI. Signing pending a choice (public Sigstore log vs key pair).
- [ ] Google groups against a real Workspace (needs one)
- [ ] Then P3 (backlog §§ by area)

- Full backlog (gaps vs upstream, Phase 7, bugs, deferred minors): [`backlog.md`](backlog.md) (2026-11-19).

## Review

### Phase 1 (2026-11-16, branch `phase-1-core-mcp`, 11 commits)
- 92 tests green on SQLite and Postgres; lint + typecheck + `next build` clean. Live check via `pnpm dev` + curl: 401 without token, publish/list OK, 40 MB body → 413.
- Final review (fresh Opus reviewer): 0 critical, 3 important + 1 promoted minor — all fixed with RED→GREEN tests.
- Deferred minors: slug-race returns internal_error; create-entity CLI not atomic; isSystem by identity; throttle last_used_at writes; token narrowing target validation; fsync blobs.
- Phase 2 needs: openid-client + OIDC/Google, admission rules, invites, sharing UI, token UI. Reuse `ensureUser` (src/domain/users.ts).


### Phase 2 Task 7 — web UI manual check (2026-11-16)
- `pnpm dev` on throwaway SQLite (/tmp/ag-manual.db) + stub IdPs :4000 (dev@example.com) and :4001 (guest@example.com), driven by curl (no-JS form posts):
  bootstrap-admin login → `/` lists entities; `/admin` create entity "acme" (first admin = self); `/admin/idps` add second IdP; `/e/acme` create project;
  `/share/project/<id>` share to unknown email → invite link shown once; fresh cookie jar opens invite → signs in with the :4001 IdP → admitted by invite (rule 5) → project under "Shared with me";
  `/settings/tokens` create → token + Claude Code/Codex/Cursor snippets with `${APP_URL}/mcp`; token works against `/mcp` list_entities.
  Guest gets 404 on entity settings / admin; link-provider POST without Origin → 403; linking another user's identity → `/settings/accounts?error=denied` (fixed copy); sign out everywhere → 307 to /login.
- Not checked: visual 375px rendering (browser window could not be resized); CSS uses wrapping rows, `minmax(320px,1fr)` grids and scrollable tables.

### Phase 2 (2026-11-16/17, branch `phase-2-login-users`, stacked on phase 1)
- Subagent-driven: 8 tasks, each reviewed; 4 fix rounds; final whole-branch review → I1–I4 + 2 minors fixed. 197 tests green on SQLite + Postgres; lint/typecheck/build clean.
- Rulings:
  - | T3→T4 | callback route (T3 files) calls admitLogin (T4) which doesn't exist yet | CONFLICT → Ruling A |
  - | T4→T5 | admission rule 5 calls acceptInvitesForEmail (T5) built later | CONFLICT → Ruling B |
  - | T5↔T6 | "external rules as Task 5" shared by createInvite and setShareMember | needs shared helper → Ruling C |
  - | T3→T7 | manual check uses stub-idp --serve mode | T3 must provide it → Ruling D |
  - Ruling A: Task 3 creates oidc.ts + login + logout routes; the callback route file moves to Task 4 (after admitLogin exists) — keeps each task green — cost if wrong: none
  - Ruling B: execution order 1,2,3,5,4,6,7,8 (invites before admission) — admission rule 5 depends on invites — cost if wrong: none
  - Ruling C: Task 5 exports assertGrantAllowed(ctx, trx|db, { entityId, isEntityMember, role }) used by invites and (Task 6) sharing — one rule, two callers — cost if wrong: small
  - Ruling D: Task 3's stub-idp.ts also runs standalone (`pnpm tsx tests/helpers/stub-idp.ts --serve`, port 4000, fixed verified user from STUB_EMAIL env) — Task 7 manual check needs it — cost if wrong: none
  - Task 2: Ruling: (plan-mandated finding) do NOT strip issuer trailing slash — OIDC requires exact issuer match; Authentik/Auth0 issuers end in "/"; store trimmed-only, compare slash-insensitively only for bootstrap duplicate detection — spec §7.1 binds on exact (iss, sub) — cost if wrong: none
  - Task 5: dispatched next per Ruling B (base d031364, implementer sonnet)
  - Task 7: Ruling: invite already accepted by the current user (auto-accepted at login) → invite page redirects to the target (entity → /e/<slug>, project → /p/<id>, artifact → /a/<id>) via a domain lookup by token hash with accepted_by === userId; acceptInvite reuse semantics unchanged — keeps the security test, fixes the UX — cost if wrong: small
  - Final: Ruling: I1 — first OIDC login may bind to an existing user only if that user has zero identities, email_verified, and the user is an instance admin, has an entity membership, or has a pending invite (spec §6 "via a pending invite/grant"); otherwise link_required stays — cost if wrong: an IdP that asserts a pre-provisioned user's verified email before they log in could claim that account (IdPs are admin-configured)
  - Final: Ruling: I2 — removeEntityMember downgrades the removed user's owner shares on that entity's targets to editor (keeps collaboration, removes owner rights; entity admin's implicit owner covers orphaned targets) — cost if wrong: owner may expect full removal instead
  - Final: Ruling: I4 — git rm --cached the tracked .superpowers scratch files and ignore .superpowers/; no history rewrite (branch never pushed, no remote); local dev tokens must be revoked — controller's revoke command was blocked by the auto-mode classifier, so this is surfaced to the owner — cost if wrong: tokens valid only against the owner's local dev SQLite DB
- Deferred minors:
  - Task 1: minor (deferred): decryptSecret should enforce 16-byte tag/12-byte IV (authTagLength); tests for tampered tag/garbage input
  - Task 1: minor (deferred): db unique tests use bare rejects.toThrow()
  - Task 2: minor (deferred): updateIdp lacks createIdp's non-empty validation
  - Task 2: minor (deferred): no unique on identity_providers.issuer (bootstrap race / duplicate IdPs); identities still unique on (iss, sub) so no account confusion
  - Task 2: minor (deferred): OIDC_ISSUER not validated at config load; missing tests for updateIdp Forbidden/NotFound and 127.0.0.1
  - Task 2: minor (deferred): createIdp allows slash-variant duplicates of same issuer
  - Task 3: minor (deferred): JWKS refetched per login (cache Configuration per IdP)
  - Task 3: minor (deferred): /auth/login/* unauthenticated DB writes — cover with Phase 7 rate limits
  - Task 3: minor (deferred): logout has no Origin check (SameSite=Lax only)
  - Task 3: minor (deferred): TypeError→'provider' mapping coarse; no route-level tests for login/logout headers
  - Task 3: minor (deferred): RFC 9207 iss check absent (admin-configured IdPs); stub advertises localhost but binds 127.0.0.1
  - Task 5: minor (deferred): invite page reflects ?error= text (spoofable message) — Task 7 should map to fixed codes
  - Task 5: minor (deferred): filler assertion expect(crypto).toBeDefined(); .catch(()=>null) swallows non-Forbidden errors in a test
  - Task 5: minor (deferred): no negative authz tests for listInvites/revokeInvite/entity-scope by non-admin
  - Task 5: minor (deferred): accept doesn't re-check artifact still loose; such invite can't be revoked afterwards
  - Task 5: minor (deferred): instance admin who isn't an entity member is treated as external at invite accept
  - Task 4: minor (deferred): callback rethrows non-LoginError → 500 without clearing ag_login (fails closed)
  - Task 4: minor (deferred): rule 6 vs concurrent CLI create-admin can yield two operator-sanctioned admins; comment overstates "never two admins"
  - Task 4: minor (deferred): bootstrap email with a pending invite becomes non-admin (rule 5 before 6) — unlikely since invites need an admin
  - Task 4: minor (deferred): link w/o email stores '' in identities.email; ensureUser race in CLI path returns existing user unpromoted; e2e tests mutate process.env; rule 2 trusts caller (doc it)
  - Task 6: minor (deferred): deactivateUser revokes sessions after commit (getSessionUser already rejects inactive users, so no exposure)
  - Task 6: minor (deferred): last-owner/last-admin read-then-write races under READ COMMITTED (needs row lock)
  - Task 6: minor (deferred): missing token-Forbidden tests for entity/user admin fns; listUsers wildcard escape untested; entity name length unbounded
  - Task 7: minor (deferred): createEntityAction not atomic (validate admin email first); invite page maps errors by message text; setUserStatusAction allowlist; CopyButton no catch on http; error log drops stack; expired invites shown as Pending; IdP secret can't be cleared; instantInsights validation lowered app-wide; tokens not project-narrowable in UI
  - Task 8: minor (deferred): .gitignore `.env*` still ignores .env.example (add !.env.example); README bootstrap-admin note omits "only while no instance admin exists"
  - Final: minor (deferred): M3 updateIdp empty clientId; M4 self-deactivation/last-instance-admin guard; M5 createTokenAction unrelated entityId; M6 invite token in login_attempts.return_to for 10 min; M7 login while signed in doesn't revoke old session
  - Final: minor (deferred): concurrent first logins via two IdPs can both bind a pre-provisioned user (two linked logins, not takeover); invite-only pre-provisioned user binds even if invite now disallowed; rule-4 bind lacks identity.linked audit; last-admin/owner checks lack row locks
- OWNER ACTION: revoke dev tokens once committed in .superpowers/ (local data/ DB only) — or delete data/ and re-bootstrap.

### Phase 3 (2026-11-17, branch `phase-3-viewer`, stacked on phase 2)
- Inline execution, 7 tasks + final Opus review (3 important + 2 minors fixed RED→GREEN). 277 tests green on SQLite + Postgres; lint/typecheck/build clean; live e2e + Chrome check of viewer and diff.
- Rulings:
  - Pre-flight Ruling: verifyContentToken signature fixed in plan to ({versionId, now}) returning {userId} — earlier draft had a stray param — cost if wrong: none
  - Ruling: execute Task 3 (markdown) before Task 2 (serving) — serveContentFile calls renderMarkdownPage — cost if wrong: none
  - Task 2: Ruling: internal content route lives at src/app/content/[versionId]/[token]/[[...path]]/route.ts (not _content — underscore folders are private/non-routable in App Router; optional catch-all so the bare root serves the entry); proxy 404s /content/* on the app host — cost if wrong: none
  - Task 4: Ruling: viewer styles appended to src/app/globals.css instead of a separate viewer.css — one stylesheet with shared tokens — cost if wrong: none
  - Task 5: Ruling: Hunk union adds {type:'skip', count} for collapsed unchanged runs (plan listed add|del|ctx only) — UI needs to show elided context — cost if wrong: none
  - Task 6: Ruling: effectiveRole/requireRole gain opts.includeDeleted (used only by restore/listDeleted) — restore needs the owner check on a deleted artifact — cost if wrong: small
  - Task 6: Ruling: LocalBlobStore.put refreshes mtime when the blob already exists — otherwise GC's 1 h grace misses re-uploads of old orphan content (test 're-uploading an old orphan blob…' RED→GREEN) — cost if wrong: none
  - Task 6: Ruling: migrateToLatest takes optional schema (Kysely migrationTableSchema); pg test helper passes its schema — two concurrent test schemas (or leftovers from crashed runs) made Kysely skip creating kysely_migration_lock; root cause of the Phase 2 Task 8 "leftover schemas" incident — cost if wrong: none
  - Task 7: Ruling: next.config skipTrailingSlashRedirect + proxy redirects app paths itself — found in live e2e: Next's slash redirect broke content entry URLs and relative links (proxy test RED→GREEN) — cost if wrong: none
  - Final: Ruling: __Host- session cookie prefix deferred — CSP sandbox already stops content from setting cookies; prefix is defence-in-depth against other same-site code — cost if wrong: weaker posture only when CONTENT_DOMAIN or other apps share the app's parent domain
- Deferred minors:
  - Final: minor (deferred): M2 pending artifact-scoped invites survive a move; M4 GC stat→rm race; M5 purged artifacts leave invite rows; M6 listDeletedArtifacts N queries; logout has no Origin check

- Flaky (2026-11-17): one Postgres test failed once right after the merge run (1/281), then passed 5 reruns; test name not captured. Suspect the timing assertion in tests/diff.test.ts (\"returns quickly\" < 3 s) under load. Capture the name next time it fails.

### Phase 4 (2026-11-17, branch `phase-4-comments`)
- Inline execution, 6 tasks + final Opus review (2 important + 2 minors fixed). 322 tests green on SQLite + Postgres; Chrome check of pin/highlight/reply/resolve.
- Rulings:
  - Ruling: add_comment MCP tool added beyond spec (agents can start threads) — owner informed at check-in.
  - Ruling: iframe messages verified by event.source === iframe.contentWindow, not origin (content origin is opaque under CSP sandbox) — owner informed.
  - Task 2: Ruling: images disabled in comment markdown (no external loads/tracking pixels on the app origin); empty soft-deleted threads are removed when their last reply goes — cost if wrong: none
  - Task 5: Ruling: comment action cores live in src/web/actions.ts (reuse run()) and tests in tests/web-actions.test.ts, not separate files; panel uses an absolute overlay on narrow screens instead of a Sheet — simpler, same behavior — cost if wrong: none
  - Final: Ruling: promoted M1 (highlight across nodes, file check) — same root cause as I1 and user-visible; verified in Chrome (selection across <strong> highlights); no unit test (browser-only script) — cost if wrong: low
- Deferred minors:
  - Final: minor (deferred): M2 artifact JS can forge/replace the pending selection (inert, user sees it before posting); M3 ag:highlight posted with '*' (quote only, unavoidable for opaque frame); M4 panel opens after hydration on wide screens (flicker); M6 author downgraded to viewer can still delete own comments but not edit

### Phase 6 (2026-11-17, branch `phase-6-tags`, stacked on phase 4)
- Inline execution, 6 tasks + final Opus review (1 important + 4 minors fixed). 344 tests green on SQLite + Postgres; Chrome check of filters, tag editor, admin tags.
- Rulings:
  - Task 3: Ruling: browseEntity filters in memory on top of listProjects/listArtifacts instead of a new SQL query — visibility rules reused verbatim (no second copy to drift), search is a JS substring so %/_/\ are literal by construction — cost if wrong: slow only for entities with many thousands of items (ponytail note in code)
  - Task 5: Ruling: tag filters are links/GET params with repeated `tag` (not `tags=a,b`) and server-rendered chips instead of a command popover — shareable URLs, no client state, no Radix-unmount-in-GET-form issue — cost if wrong: none
  - Task 5: Ruling: tag editor suggestions = tags in use on things the actor can see (not every entity tag) — avoids leaking tag names of hidden projects to collaborators — cost if wrong: an editor may retype a tag name that exists on hidden items (it's reused, not duplicated)
  - Final: Ruling: I1 fixed by showing in-project artifacts whose OWN tags match (spec §7.7b only says project tags aren't inherited; `deep` still adds inheritance) — cost if wrong: filtered lists include in-project artifacts the spec author expected hidden
- Deferred minors:
  - Task 3: minor (deferred): pre-existing vitest warning "ESM syntax in a file loaded as CommonJS (vitest.config.ts)" — rename to vitest.config.mts
  - Final: minor (deferred): M2 concurrent renames to the same name → 500 instead of Conflict; M6 publish_artifact + tags not atomic; M7 IN-list size limits on huge entities; M8 collaborators can confirm guessed tag names; M9 tag checkbox ids contain spaces

### Password login (2026-11-18, branch `password-login`, 8 commits, base `9e7c5ca`)
- Inline execution, 7 tasks + final Opus review (1 critical, 2 important fixed RED→GREEN). 449 tests green on SQLite + Postgres; lint/typecheck/build clean; Chrome check on :3100 (wrong login, invite → password account, change pw, password sign-in, admin reset link, forgot without SMTP).
- Rulings:
  - Task 1: migration 0006 (0005 taken); blob store unchanged (put already mkdirs) — cost: none
  - Task 2: common-password list = SecLists NCSC 100k filtered to 12–128 chars (1197) — the 10k list has almost nothing ≥12 — cost: none
  - Task 2: PepperMissingError fails closed; rehash also on bcrypt cost change; BCRYPT_ROUNDS 4–15 — cost: none
  - Task 3: setPassword keeps the current session; password audits = SYSTEM + {email, ip}; change-password guesses throttled per user — cost: none
  - Task 4: forgot-password mail sent un-awaited (timing); residual DB-write timing accepted — cost: small existence signal
  - Task 5: invite sign-up only for emails with no account; rule 4 for password users binds iff email verified — cost: CLI-provisioned users use reset links
  - Task 6: CLIENT_IP_HEADER; unset → per-IP keys skipped (shared bucket = global lockout DoS) — cost: no per-IP limit until set
  - Final: C1 fix — invite sign-up is unverified (inviter holds the link); admin reset links don't verify; add-by-email skips unverified password-only accounts — a squat blocks the real person's SSO until an admin deactivates it
  - Final: I1 table added inside unreleased migration 0006 — cost: dev DB that ran old 0006 needs a reset
- Deferred minors: M1 login success clears per-IP counter; M2 change/reset don't map PepperMissingError; M3 reset doesn't clear lockout; M4 change/set doesn't kill outstanding reset links; M5 reset budget can be burned by others; login form clears email after a failed try.
- Phase 5 plan written: [`2026-11-18-phase-5-group-sync-plan.md`](plans/2026-11-18-phase-5-group-sync-plan.md) (awaiting owner review). Phase 5 migration becomes 0007.

### Phase 5 (2026-11-18, branch `phase-5-groups`)
- Inline execution, 7 tasks + final Opus review (7 important fixed RED→GREEN). 505 tests green on SQLite + Postgres; lint/typecheck/build clean; Chrome check of entity settings, share page, admin status (fake directory, no real Google call).
- Rulings:
  - Pre-flight: T3 create/delete call T4 syncGrant/reconcileTarget; T4 needs T3's downgradeOwnerShares → Ruling: order 1, 2, 4, 3, 5, 6, 7; downgradeOwnerShares extracted at the start of Task 4 — cost if wrong: none
  - Task 2: Ruling: createDirectory takes a 3rd opts { retryBaseMs, maxBodyBytes } so tests don't wait 1 s per retry; requests also time out after 30 s — cost if wrong: none
  - Task 4: Ruling: an admin's explicit entity role change (addEntityMember upsert) now also sets source 'direct' — otherwise the next sync would undo the admin's change to a group-sourced member — cost if wrong: none
  - Task 4: Ruling: reconcile never removes the last entity admin (logs a warning instead); timer skips a tick while a run is still going; CLI `group-sync` exits 1 when any grant failed — cost if wrong: none
  - Task 3: Ruling: invites' authorize exported as authorizeTarget(ctx, actor, target, what='invites') so error text names group access — one authorization rule for invites and grants — cost if wrong: none
  - Task 5: Ruling: applyGoogleAccess takes the claims (not just email) to refresh the identity email by (issuer, sub), and reconciles every target whose cache lists the email, not only the grants checked — a failed hasMember at a new user's first login would otherwise leave their already-cached group access unapplied — cost if wrong: none
  - Task 5: Ruling: admission rule ids widened to number | string for '5b'; domain auto-join audited as entity.domain_joined — cost if wrong: none
  - Task 6: Ruling: Chrome check found a malformed key surfacing as "Directory API unreachable" after 3 retries — fixed at the root: config validates private_key with createPrivateKey at startup, and only network errors / timeouts / 429 / 5xx are retried (tests RED→GREEN) — cost if wrong: none
  - Task 6: Ruling: Google errors while checking a new group become InvalidInput "Couldn’t check the group with Google: …" (logged) — cost if wrong: none
  - Final: Ruling: schema 0007 changed in place (group_grant_members keyed on subject, + member, checked_at) — branch unmerged, never deployed — cost if wrong: a dev DB that ran old 0007 needs a reset
- Deferred minors:
  - Final: minor (deferred): M-1 unlinking a domain matches members by users.email LIKE, misses domain joiners whose account email differs
  - Final: minor (deferred): M-2 rule 5b can create an account that then gets nothing (external sharing off on every granted target)
  - Final: minor (deferred): M-3 group sync timer never starts (silently) if the DB isn't ready at boot
  - Final: minor (deferred): M-4 adding a group waits for the full first expansion (huge groups can time out the request; grant is saved)
  - Final: minor (deferred): M-5 no index for the identities join (moot after I-1: joins on subject; identities(issuer, subject) is unique-indexed)

## Audit fixes (run-1, branch `fix/audit-findings` off main) — one commit per finding
- [x] H1 inviter pre-creates invitee account. Ruling: verify link requires the account password (not the audit's "drop password on verify", which would make every honest invitee reset) + first mailed reset revokes API tokens and identities. Tests: password-reset.test.ts "audit: inviter pre-creating…"
- [x] H2 invite sign-up: applies only the presented invite (applyInvite exported from invites.ts); the rest are applied on first mailbox proof (verifyEmail, first mailed reset). Tests: "audit: invite sign-up must not sweep…"
- [x] H3 visibleText: each regex also ends at end-of-input (unclosed = hides rest, matched once) → linear. Ruling: skipped 1 MiB anchor cap — linear is enough, cap would mark big-file anchors "not found". Tests: tests/visible-text.test.ts
- [x] L unlinkDomain: removes domain-sourced members no remaining linked domain covers (users.email OR Google identity email). Ruling: no membership-source migration (domain:<d>) and refuseManagedRemoval unchanged — leftover rows only exist pre-fix; deactivate covers them. Tests: group-grants.test.ts "audit: unlink also removes…"
- [x] L createApiToken: entityId must be in listEntities(actor); projectId must be readable (getProject) and inside entityId. Tests: tokens.test.ts "audit: token narrowing…"
- [x] L tag oracle: outsiders may only use tags in listTags(actor); setTags reuses assertCanUseTags. Ruling: did not reorder publish_artifact checks — with visible-only tags the order leaks nothing. Tests: tags.test.ts "audit: …no name oracle"
- [ ] Flaky (pre-existing on main, SQLite): group-sync.test.ts "two grants on one target…" and "losing a group entity membership downgrades…" sometimes keeps editor/group:ge after removal (~5/6 runs). Investigate — may be a real sync bug.
- [x] Deps (branch fix/deps, 3a8340f): shadcn→devDeps, overrides glob>=14.0.2 minimatch>=11.0.1; audit --prod clean. Accepted: picomatch 4.0.7 high ×2 dev-only via shadcn, no patched release (recheck later).

### Docs, CLI, skill (2026-11-18, branch `docs-cli-skill`, 5 commits)
- 527 tests green on SQLite (11 new CLI tests); typecheck + lint clean. No DB changes, so pg suite not rerun. Live: every SKILL.md command run against `pnpm dev` on a throwaway DB.
- Final review (fresh Opus): 0 critical, 1 important + 4 minors promoted (token echo on bad header, config snippet leak, redirects, non-UTF-8 corruption, single binary file) + docs token-narrowing claim — all fixed RED→GREEN.
- Deferred minors: symlinks silently skipped; stack traces on local I/O errors; help "([] clears)" wording; `--quote ""` drops anchor.
- `.env.example` not checked against docs/configuration.md (read denied by permissions).
- Merged to main 2026-11-18 (rebased onto ea1cd7e search; added `ag search`). Not pushed. Pre-existing flake: tests/group-sync.test.ts fails ~1 in 3 runs on main too (different syncGrant tests).

### Mermaid in Markdown (2026-11-19, branch `markdown-mermaid`)
- mermaid@12.3.0 pinned; served from app host `/vendor/mermaid.js?v=<sha>`; 542 tests green, typecheck/lint/build clean; live Chrome check: 2 diagrams rendered as SVG, only app + content hosts contacted. Docker build must ship node_modules/mermaid/dist/mermaid.min.js.

### Built-in docs (2026-11-19, branch `builtin-docs`, 7 commits)
- docs split user/admin; startup seed of "ArtifactGate" entity with "How to use" (everyone) + "Admin guide" (instance admins); /downloads for ag.mjs + SKILL.md. 559 tests green on SQLite + Postgres (except known group-sync flake); typecheck/lint/build clean; live curl check as stub-IdP user.
- Final review (fresh Opus): 2 important fixed RED→GREEN (system user bindable via SSO rule 4; Postgres collation → new version every start). Deferred minors: orphan entity on crash/race between create and key; builtin shares unaudited; deactivated system user logs error each start; last-admin on built-in entity untested.
- group-sync flake root cause: ms timestamps — two syncs in one ms make `checked_at < startedAt` miss stale rows (src/jobs/group-sync.ts:144,148). Not fixed yet.

### Artifact links (2026-11-19, branch `artifact-links`, 2 commits)
- Same-project links by slug via bridge hand-off (ag:open) → openArtifactLink → resolveArtifactLink. 566/567 (only group-sync flake), typecheck/lint/build clean; live Chrome: sibling nav, Back, missing toast, flood (60 msgs → 3 lookups, fixed text), folder link.
- Review (fresh Opus): fixed folder-link regression + pre-existing content route dropping trailing slash (about/ 404ed), ag:open flood/phishing echo, duplicate frame ids under cacheComponents.
- Deferred minors: <a download> links get handed off; extra version_files query per HTML page; resolve loads full file list + project list; %2F decodes to /; openArtifactLink server action has no unit test (requireUser).

### Group-sync timestamp tie (2026-11-19, `28c54f0`)
- Root cause: two syncs of one grant in the same ms → second sync's `startedAt` equals the first's rows' `checked_at`, so `checked_at < startedAt` kept leavers. Fix: `startedAt = max(now, max(checked_at)+1ms)`. Deterministic test (frozen clock) RED→GREEN; group-sync 10/10 runs; 568 tests SQLite + Postgres.

### Ship basics (2026-11-19, branch `ship-basics`, 6 commits, merged `28e65dc`)
- 582 tests green on SQLite + Postgres; lint/typecheck clean; clean-checkout `next build` with no env; container smoke tests on SQLite and Postgres compose (health, admin.mjs, ag publish, docs seeded, restart persistence); amd64 cross-build run under emulation; first GitHub CI run green.
- Found while building: GET route handlers prerendered at build needed runtime config (now touch request / `connection()`); better-sqlite3 node-gyp rebuild on Alpine (`neverBuiltDependencies`); admin CLI couldn't resolve better-sqlite3 in standalone (symlink); internal docs traced into the image (`.dockerignore`).
- Final review (fresh Opus): fixed placeholder APP_SECRET accepted in production, broken "without Docker" doc, IP not passed to token auth, forgot-password limiter unbounded, CI cancelling main runs, `.next` not writable. Image optimized after owner asked: 269 → 236 MB, node_modules 75 → 27 MB, no emulated `next build`.
- Sizing measured: idle ~80 MB RAM, peak ~350 MB under 100 parallel clients; recommend 2 vCPU / 2 GB / 20–40 GB for a team.
- Deferred minors: in [`backlog.md`](backlog.md) (ship-basics review minors).

### Version tools (2026-11-20, branch `version-tools`)
- 627 tests green on SQLite + Postgres; typecheck/lint/build clean. Live (Chrome, stub IdP): Make current v1 → v3 "Restored from v1"; Download single file / ZIP / 404; diff renamed + size/hash.
- Final review (fresh Opus): 0 critical/important. Promoted + fixed: web Make current now sends `expectedVersion` (publish in between → Conflict, not a silent restore on top).
- Deferred minors: web Make current not rate-limited (MCP is); ZIP deflates already-compressed files and runs sync on the request thread, no download limiter; non-numeric `?v=` downloads latest; no route-level download test (ZIP test skips without unzip/python3); Content-Disposition safe only while slugs stay `[a-z0-9-]`; rename pairing sorts with localeCompare vs code-unit sort elsewhere; Make-current confirm button styled destructive.

### Pages sidebar (2026-11-20, branch `pages-sidebar`)
- 628 tests green (SQLite; no DB change); typecheck/lint clean. Live (Chrome): wide open by default, pick + in-frame link move the highlight, hide → floating button, choice survives reload, 400 px overlay closes on pick, folder grouping, single-file unaffected. `pnpm dev` plain loads showed a hydration mismatch from stale non-hashed dev chunks; hard reload clean.
- Final review (fresh Opus): 0 critical/important. Fixed: sidebar picks use the freshest `frameSrc` (pinned frame token could expire after 12 h), backdrop not focusable, floating button's accessible name = its visible text. No component test harness (vitest node env), so these were checked by typecheck/lint, not RED→GREEN.
- Deferred minors: button→sidebar flash on wide hard loads (server can't know width); focus not moved on toggle; frame squeezed at 768–1023 px with Comments open too; overlay state survives resize; folder sort puts `guide-old` between `guide` and `guide/sub`; no Escape to close overlay.

### Share dialog (2026-11-20, branch `share-dialog`)
- 631 tests green (SQLite; no DB change); typecheck/lint/build clean. Live (Chrome, owner): add person, role change (keyboard: arrows don't save, Enter does), remove with confirm, invite link + revoke, Copy link, Done/Escape close, ⌘K to the same page closes it, direct `/share` = full page, project page. Read-only dialog checked by test only (stub sign-in is always the owner). Fixed while testing: one-time link box overflowed (shared `Secrets` grid now `minmax(0,1fr)`).
- Final review (fresh Opus): 0 critical, 1 important fixed (soft navigation to the page itself kept the dialog → `@modal/page.tsx`). Promoted + fixed: native role select saved on every arrow key → Radix Select; avatars get dark-mode colours.
- Deferred minors: role change for an unverified password-only member goes through `shareForm` by email and creates an invite instead (same on the full page; needs a by-userId action); `loadShare` tests cover projects only (artifact scope note / hidden project / groups untested); Copy-link timer not cleared on unmount.

### Project rename/archive + browse by comments (2026-11-20, branch `projects-and-browse`)
- 652 tests green on SQLite + Postgres (migration `0011`); typecheck/lint/build clean. Live (Chrome): rename (slug kept), archive confirm + badge + banner, entity list hides it / `?archived=1` shows it flagged, open-comments chip + latest-comment sort, `ag publish` into archived → `conflict: project is archived`.
- Final review (fresh Opus): 0 critical, 1 important fixed (`resolveProject` now also matches the display name, so after a rename an agent using the new name neither duplicates the project nor slips past the archive guard). Promoted + fixed: built-in docs refresh skips a guide whose project is archived (was failing every startup); open-thread count matches the artifact page (a deleted root with replies stays open); artifacts of archived projects keep "in <project>" in search; artifact page hides archived move targets and Make current, notes "in an archived project".
- Deferred minors: archive race windows on Postgres (publish check outside the txn; insertVersion reads archived_at without locking the project row — at most one write lands at archive time); Home "Shared with you", Library, omni-search and tag counts still list archived projects unflagged; `setProjectArchived` reads state outside its txn (concurrent archives → two audit rows); blobs stored before the archived refusal (GC cleans up); `commentStats` hand-rolls chunking instead of a shared `inChunks`.

### Service accounts (2026-11-21, branch `feat/service-accounts`)
- 745 tests green on SQLite, 751 on Postgres (migration `0012`); typecheck/lint clean.
- Review (fresh Opus): 2 important fixed — service accounts could get a password through reset links (now refused everywhere), and entity admins could undo an instance admin's deactivation / tokens-off (now `service_locked`). Also: instance admins may rotate service tokens, the tokens page lists only the user's own entities, fixed `@service.invalid` addresses.

### Point/region comments on images (2026-11-21, branch `feat/image-comments`)
- 749 / 755 tests green; review: no security issue. Fixed: region anchors only on image *file* artifacts (images inside sites have no page to pin on), plain MCP anchor object (extra keys dropped as before), stuck pending marks, viewers without comment rights can't drop pins, `pointercancel`.

### CLI sign-in and setup (2026-11-21, branch `feat/cli-connect`)
- 762 / 768 tests green. Review: 3 important fixed — a failed macOS keychain write printed the token (errors now redacted), Codex `config.toml` rewrite could delete or duplicate tables (real header scanner, refuses forms it can't rewrite), profile tokens could be sent to another `--url`. Also: confirmation code on the approval page, error codes instead of URL text, rate limit + body cap on the exchange, atomic 0600 writes.
- Known: `ag connect claude` passes the token on `claude`'s argv (visible to local users for a moment; docs say use `--print` on shared machines); a re-login leaves the previous token valid until it expires.

### S3-compatible storage (2026-11-21, branch `feat/s3-storage`)
- 770 / 775 tests green; SigV4 matches four AWS-published signatures; tested against an in-process fake S3 (no MinIO here). Review: fixed missing-bucket = "healthy", no timeouts, silent truncated listings, `S3_PREFIX` with `../` reaching another bucket, restore swapping the DB before checking files.
- Known: a re-upload of the same bytes in the ~1 s between GC's HEAD and DELETE can lose that object (content unreferenced for 30+ days); conditional deletes would close it.

### Staged uploads (2026-11-21, branch `feat/staged-uploads`)
- 779 / 784 tests green. Review: 4 important fixed — lying sizes for existing content could exhaust memory, a late failure could publish twice (the upload is now marked committed inside the publish transaction), no caps on open uploads, and `missing` was an existence oracle across tenants (dedupe now only within the target artifact).

### MCP OAuth 2.1 (2026-11-21, branch `feat/mcp-oauth`)
- 791 / 796 tests green; `next build` lists all six new routes. Review: 4 important fixed — pre-consent errors redirected to self-registered clients (open redirect; now shown on our page), two concurrent refreshes defeated reuse detection (now one transaction under a family row lock; verified on Postgres), unauthenticated registration could fill the client table (global + per-IP/64 limits, eviction of unused clients), and the consent page could be framed (`frame-ancestors 'none'` on app pages).
- Not yet tried against real Claude Code / Cursor clients.

### CI flake (2026-11-21, `b7a686a`)
- The service-accounts merge failed CI once on Postgres: a test slept 20 ms for an un-awaited mail. Tests now wait for the mail itself.
