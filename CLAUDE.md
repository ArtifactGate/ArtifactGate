# ArtifactGate

Self-hosted artifact server shared by coding agents over MCP. Free/open stack only — no paid or vendor-locked dependency in any code path.

Spec: `docs/specs/2026-11-16-artifactgate-design.md`.

## Project tracking (in the repo: several collaborators)
- `docs/roadmap.md` (done / next / review notes), `docs/backlog.md` (every open item, P1–P3), plans in `docs/plans/`, designs in `docs/specs/`. This repo overrides the global "tasks outside the repo" rule: write plans and roadmap updates here, and tick roadmap/backlog items in the same commit as the work.
- Personal workflow lessons stay outside the repo (`~/Project/tasks/ArtifactGate/lessons.md`).

## Stack
Next.js (App Router) + TypeScript, Tailwind v4 + shadcn/ui (Radix base, zinc neutrals + indigo accent per docs/design.md, lucide icons), Kysely (Postgres **and** SQLite, chosen by `DB_DIALECT`), content-addressed blob store (local disk or S3-compatible), `@modelcontextprotocol/sdk` at `/mcp`, pino, Vitest.

## Commands
- `pnpm dev` — app on :3000
- `pnpm test` — full suite on SQLite
- `docker compose -f docker-compose.dev.yml up -d && pnpm test:pg` — same suite on Postgres (port 55432)
- `pnpm typecheck`, `pnpm lint`
- SQLite: `createDb` creates the database file's folder; the blob store creates `STORAGE_PATH` on first write.
- `pnpm tsx tests/helpers/stub-idp.ts --serve` — local stub OIDC provider on :4000 (`STUB_PORT`, `STUB_EMAIL`), auto-approves; dev/tests only
- `pnpm admin <cmd>` — bootstrap CLI in `scripts/admin.mts` (create-admin, create-entity, create-token, migrate, gc, group-sync, seed-docs, check, support-bundle, backup, restore); runs as SYSTEM actor, never import it from HTTP code. `restore` runs before any ctx (`runRestore`): the database it replaces must not be open. `src/jobs/backup.ts`: SQLite `VACUUM INTO`, Postgres pg_dump/pg_restore with the connection in `PG*` env (`pgEnv`), never on the command line. Compose wrappers: `scripts/backup.sh`, `scripts/restore.sh`.

## Docs, CLI, skill
- Docs are Markdown: `docs/user/` (User guide) and `docs/admin/` (Admin guide), each with `index.md`; both are also published into the app (see Built-in docs). Links stay inside their guide folder (`tests/docs.test.ts`), except the User guide download links `../../cli/ag.mjs` / `../../skills/artifactgate/SKILL.md`. Repo-only: `docs/development.md`, `docs/design.md`, `docs/specs/`. README keeps only the quick start + links. No docs site (repo is private).
- `cli/ag.mjs`: dependency-free Node ≥18 file, an MCP JSON-RPC client of `/mcp` (same tokens, no second API). Keep it plain JS, no imports from `src/`.
- `ag login`: loopback + PKCE, not a second API. `/cli/login` (session, `cliLoginDecision`) → `approveCliLogin` stores sha256(code) bound to the challenge (2 min, `cli_logins`, `0013`) → redirect only to `http://127.0.0.1:<port>/callback` (`cliCallbackUrl`) → `POST /api/cli/token` → `exchangeCliLogin` burns the code in its own statement before checking the verifier, then mints a 90-day personal token. Config profiles `{default, profiles}` (old `{url, token}` = profile `default`), file mode 600 or OS keychain (`security`/`secret-tool`). `ag connect` writes the agents' own config (Claude via `claude mcp add-json`, Codex `config.toml` table, Cursor `mcp.json`); tests inject `exec`, `openBrowser`, `platform`, `hostname`.
- Adding/changing an MCP tool in `src/mcp/server.ts` → update the `ag` command, `tests/cli.test.ts`, `docs/user/cli.md`, `docs/user/agents.md` tool table, and `skills/artifactgate/SKILL.md`.
- New env var in `src/config.ts` → row in `docs/admin/configuration.md` (and in `.env.example` if useful). `tests/docs.test.ts` fails if a variable the app reads is undocumented or `.env.example` names one it doesn't read.

## Built-in docs
- `src/jobs/builtin-docs.ts` (startup via `src/instrumentation.ts`, `pnpm admin seed-docs`): built-in entity "ArtifactGate", project "How to use" (User guide, viewer share `source='builtin'` for every user) and project "Admin guide" (no shares → instance admins only). Guides must be separate projects: access inside a project comes from the project's shares (plus any per-artifact shares).
- Owner is a system user `docs@artifactgate.invalid` (no identity/password). State in `instance_settings` (`DOCS_KEYS` in `src/domain/builtin-docs.ts`): steps resume after a crash; a deleted guide is never recreated or updated.
- New users get the share inside `ensureUser` (`shareUserGuide`), the only user-creating function.
- `/downloads/ag.mjs`, `/downloads/SKILL.md` (`src/content/downloads.ts`, fixed allowlist, session only). Absolute links in Markdown artifacts get `target="_blank"`.
- A container image must ship `docs/`, `cli/`, `skills/`, and the mermaid bundle (all read from `process.cwd()`).

## Ship
- Node 26 LTS (`.nvmrc`). Image: `Dockerfile` (Next standalone, non-root, `/data`, HEALTHCHECK on `/healthz`); it copies docs/user, docs/admin, cli/ag.mjs, skills/, the mermaid bundle and `dist/admin.mjs` (`pnpm build:admin`, esbuild; run with `node admin.mjs …` in the container). `.dockerignore` keeps internal docs, tests and `.env*` out.
- Image size: `images.unoptimized` + `outputFileTracingExcludes` (sharp, mermaid) in next.config; deps/build stages run on `$BUILDPLATFORM`, the run stage copies the target arch's better-sqlite3 musl prebuild (build stage drops the traced ones). Verify both arches: `docker build --platform linux/amd64`.
- `pnpm.neverBuiltDependencies: [better-sqlite3]`: it loads its bundled Node-API prebuilds; the node-gyp rebuild only fails on Alpine.
- Cache Components prerenders GET route handlers at build until they touch the request/DB/`connection()`: a handler that needs `getCtx()` must touch the request first (`void req.url`) or `await connection()`, else `next build` needs runtime config. `pnpm build` must work with no env (CI checks it).
- `/healthz` (static), `/readyz` (DB + storage) pass the proxy on any Host but the content host.
- Rate limits: `src/ops/rate-limit.ts` (`LIMITS`, state per ctx via `limitsFor`). Per-IP limits only with `CLIENT_IP_HEADER`. MCP bad tokens: lookups in flight count toward the per-IP cap only once that IP has a failure (`src/mcp/http.ts`), so clean IPs are never throttled by concurrency.
- CI `.github/workflows/ci.yml`: tests (SQLite + Postgres service) on pushes to main and on PRs; image to GHCR from main (amd64 + arm64 via QEMU: private repo). Actions pinned by SHA; Dependabot for actions, Dockerfile, compose and npm (incl. `packageManager`, which the Dockerfile installs). CI's Postgres service image must equal `docker-compose.postgres.yml`'s (`tests/ci.test.ts`).

## Rules
- Every query must work on both dialects. Portable column types only: ids `text`, timestamps ISO-8601 `text`, booleans `integer` 0/1, JSON `text`. Run both suites before committing DB changes.
- Domain logic lives in `src/domain/` as functions `(ctx, actor, input)`; HTTP/MCP are thin layers. Access checks go through `src/domain/access.ts` only.
- Non-member access returns `NotFound`, not `Forbidden` (no existence leaks).
- Versions and blobs are immutable.
- Held to `~/Project/common-tech/tech-standard/security.md` + `auth-hardening.md`. Deliberate divergence from common-tech `postgres-client.md`: Kysely multi-dialect instead of raw `pg`.
- OIDC (`src/auth/oidc.ts`, openid-client v6): `enableNonRepudiationChecks` is required — openid-client does not verify id_token signatures from the token endpoint by default.

## Auth
- Layout (`src/auth/`): `idps.ts` (IdP records, secrets AES-256-GCM via HKDF of APP_SECRET), `oidc.ts` (openid-client flow), `admission.ts` (who may log in), `sessions.ts`, `tokens.ts` (agent bearer tokens).
- Sessions: cookie `ag_session`, stored as sha256, 7 d absolute / 24 h idle TTL. Deactivating a user revokes their sessions.
- Admission order lives only in `src/auth/admission.ts`. Login binds on (issuer, subject); email admission needs `email_verified === true`; never auto-link by email to an account that already has a login. Only exception: a pre-provisioned user (zero identities, and instance admin / entity member / pending invite, e.g. created by `pnpm admin`) binds on first verified login.
- Keep the rogue-key test: it guards the `enableNonRepudiationChecks` requirement above.
- Service accounts (`src/domain/service-accounts.ts`, `users.kind = 'service'`, migration `0012`): created only through `ensureUser` by entity admins, `.invalid` address, entity member with source `service`, `can_create_tokens = 0`; tokens via `createServiceToken`, always narrowed to the entity. Admission refuses kind `service` (rules 1, 2, 4); they can't be entity admins or be removed as members (deactivate instead). `rotateApiToken`: owner, a service account's entity admins, or instance admins on service tokens — never instance admins on personal tokens (that would hand them a working credential); revoke stays open to instance admins. An instance admin deactivating a service account or turning its tokens off sets `users.service_locked` (tokens revoked): its entity admins can't reactivate it or mint tokens until an instance admin undoes it. Service accounts never get a password (login, reset request, admin reset link and reset tokens all refuse kind `service`).
- MCP OAuth 2.1 (`src/auth/oauth.ts`, `src/auth/oauth-http.ts`, migration `0015`): `/.well-known/oauth-protected-resource[/mcp]` + `/.well-known/oauth-authorization-server`, `/mcp` 401 carries `resource_metadata`. `/oauth/register` = RFC 7591 for public clients only (redirects: https, loopback http any port, private schemes; `javascript:`/`data:`… refused). `/oauth/authorize` consent page (session; `oauthDecision`): unknown client / unregistered redirect is **shown, never redirected**; PKCE S256 mandatory; `iss` on the callback. `/oauth/token`: codes burned before checking; access token = a normal `ag_` API token named `MCP: <client>` (1 h, so every token check applies); refresh `agrt_` 30 d, rotating — a spent one coming back revokes the family (`token.refresh_reused`); a refresh fails once the user revoked the family's access token or tokens are off. Open CORS on these endpoints only. GC prunes codes, refresh rows and idle clients.
- API tokens: users may create them unless an instance admin turns it off (`users.can_create_tokens`, `setTokenPermission` in `src/auth/tokens.ts`); turning it off also revokes their live tokens. Instance admins (signed in, not via a token) can list/revoke any user's tokens at `/admin/users/<id>`. The CLI (SYSTEM) is exempt.
- Web server actions take the actor from the session only (never from input) and authorize before any lookup that could reveal existence.

## Passwords
- Off unless `PASSWORD_PEPPER` is set. Hash = `bcrypt(base64(HMAC-SHA256(pepper, pw)), BCRYPT_ROUNDS)` with `pepper_version` (`src/auth/passwords.ts`); a missing pepper version throws `PepperMissingError` → login refused + operator log, never "any password works". Old version / other cost → re-hash on login.
- `src/auth/password-login.ts`: sign-in, set/change, in-memory throttle. `tryAttempt` checks AND counts before the first await (auth-hardening §1); keep the "20 concurrent → 5 evaluated" test. Unknown email runs `verifyDummy` (same bcrypt work). One message for every refusal.
- `src/auth/password-reset.ts`: reset/verify tokens (`agr_`/`agv_`, sha256-stored, single-use, new one kills the old). Peek → policy → consume in the transaction, so a rejected password doesn't burn the link. Forgot-password always answers the same; its mail is sent un-awaited (no timing oracle).
- `src/auth/password-account.ts`: the only place a password account is created — from a live invite, for an email with no account yet. Never add open sign-up. The account starts **unverified** (the inviter also holds the link); `findUserIdByEmail` treats unverified password-only accounts as unknown so add-by-email invites the real address instead.
- Admission rule 4: a user with a password credential binds an SSO login iff `users.email_verified_at` is set. `email_verified_at` is set only by a mailed link (verify, or `reset` — not `admin_reset`) and an SSO login whose verified email equals the user's email.
- Pepper fingerprint per version in `password_peppers` (`src/auth/pepper-check.ts`): hash only via `hashWithCheckedPepper`, and `checkPepper` before verifying. `setPassword` needs a session younger than 10 minutes.
- Client IP only via `CLIENT_IP_HEADER` (`src/auth/client-ip.ts`); unset → per-IP keys are skipped, never a shared bucket.
- Mail: `src/auth/mailer.ts` (`sendMail` → false when unconfigured or failed; tests inject `ctx.mailer`). Signed-out forms: `src/web/auth-actions.ts` + `AuthForm`; `/verify/<token>` confirms on POST (mail scanners prefetch GETs).

## URLs
- Readable paths: `/e/<entity>/p/<project>`, `/e/<entity>/a/<artifact>` (+ `/diff`, `/share`). Build them only via `projectPath`/`artifactPath` in `src/domain/locate.ts`. Artifact URLs omit the project so moves don't break links; slugs are unique per entity and kept on rename.
- Slug→id lookups (`projectIdBySlug`/`artifactIdBySlug`) are unchecked: always `requireUser` first, then load through `getProject`/`getArtifact` (same NotFound for missing and hidden).
- Old `/p/<id>`, `/a/<id>[/diff]`, `/share/<type>/<id>` only redirect (after the access check). Keep them: agents and people have those links.

## Google groups + linked domains
- Directory API client: `src/google/directory.ts` (service-account JWT via `jose`, plain `fetch`, 5 MB body cap, retries only network/429/5xx). Never the Cloud Identity transitive APIs (paid). Tests inject `ctx.directory` (`tests/helpers/fake-directory.ts`).
- Grants: `src/domain/group-grants.ts` (same authorization as invites: `authorizeTarget`). New grants start at the lowest role; `setGroupGrantRole` raises it; never owner.
- `group_grant_members` = last successful resolution per grant. `reconcileTarget` (`src/jobs/group-sync.ts`) is the only writer of `source = 'group:<id>'` rows and never touches direct / invite / domain rows. A failed resolution changes nothing but the grant's `failures`/`last_error` — never revoke on error.
- Group access is matched on the Google **account id** (Directory member `id` = OIDC `sub` = `identities.subject` with issuer `https://accounts.google.com`), never on email (unverified links, recycled addresses). Cache rows carry `member` + `checked_at`; a sync keeps rows a sign-in wrote after its fetch began. Sign-in checks run in parallel, one attempt each, under a 5 s deadline, falling back to the cache. Linked domains need the `hd` claim (consumer accounts have none); only instance admins link domains (`src/domain/entity-domains.ts`).
- Login: callback runs `checkGoogleAccess` (network, before admission's transaction) → `admitLogin` (rule 5b) → `applyGoogleAccess`. Sync: in-process timer in `src/instrumentation.ts`, single replica; `pnpm admin group-sync`.
- An admin's explicit role change makes a membership `direct` (sync then leaves it alone).
- Removing a group- or domain-sourced member by hand is refused (`refuseManagedRemoval`) — it would come back. A sync never leaves an entity without an admin. Purging an artifact deletes its grants; moving keeps them.

## Viewer / content host
- `src/proxy.ts` routes by Host: `v-<versionId>.<CONTENT_DOMAIN>` serves only `/t/<token>/<path>` (rewritten to `src/app/content/…`); the app host 404s `/content`. `skipTrailingSlashRedirect` is on — content entry URLs need their trailing slash; the proxy redirects app paths itself.
- Content responses never set/read cookies; access is re-checked per request (`src/content/serve.ts`). Viewer iframe sandbox never gets `allow-same-origin`. Sandbox (iframe + CSP) = `allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals`; `allow-modals` exists only so print() works.
- File artifacts (kind `file`, design `docs/specs/2026-11-21-file-types-design.md`): exactly one file, any extension (`normalizeFilePath(p, { anyExtension })`); sites keep the extension allow-list. `fileView` (`src/content/file-view.ts`) picks the renderer from the stored content type: `media` (generated `mediaPage` in the sandboxed frame), `inline` (text as text/plain, HTML/SVG/Markdown as pages), `pdf`, `download` (attachment + download card). **The one sandbox exception**: a `file` artifact's PDF is served with CSP `frame-ancestors <app>` only (no `sandbox`: browsers won't render PDFs under it) and shown in the viewer's only unsandboxed iframe. Never widen it to other types or to PDFs inside sites.
- Viewer chrome (`src/web/viewer-chrome.tsx`): toolbar collapses into a floating button when the bridge reports scrolling down (`ag:scroll`, validated by `parseScrollMessage`), returns at the top. Print = `ag:print` message to the bridge (the frame is cross-origin); Present = fullscreen of the iframe element.
- Mermaid: ```mermaid fences in Markdown become `<pre class="mermaid">` (escaped source); the page loads the pinned `mermaid` bundle from the **app host** `/vendor/mermaid.js?v=<hash>` (`src/content/vendor.ts`, read from node_modules — a standalone/Docker build must ship that file), only when a block exists. `securityLevel: 'strict'`. Never a CDN.
- Links between artifacts: the bridge gets the version's file list (`serve.ts`); a plain click on a relative link that isn't one of those files posts `ag:open` (validated by `parseOpenMessage`, own frame only) → `openArtifactLink` server action → `resolveArtifactLink` (`src/domain/links.ts`): last path segment minus extension = slug of a sibling **in the same project**, via `listArtifacts` (hidden = missing).
- Pages sidebar (`PagesSidebar` in `src/web/viewer-chrome.tsx`, rendered by `ViewerBody` when a version has 2+ pages; helpers `src/web/pages.ts`, `groupPages` = root pages then folder headings): `ViewerData.pages` = the version's `.md`/`.html` files, entry first; the bridge posts `ag:page` on load (own frame, listed files only); a pick sets the frame `src` to `frameSrc` + path. Hidden → floating "Pages · <page>" button at the frame's top-left. Open state: wide screens remember the choice in `localStorage['ag:pages-open']` (via `useSyncExternalStore`, server snapshot = narrow/closed so hydration matches); narrow (<768 px) = overlay, never remembered, closes on pick. `ViewerBody` keeps the frame `src` stable per artifact version (refreshes mint new tokens and would reload the frame) until a refresh brings a token 11 h newer (`tokenExpiry`; tokens live 12 h).
- Diffs render as React text only — never `dangerouslySetInnerHTML`. Renames = a removed path whose exact sha reappears at an added path (one-to-one, path order); non-text files carry size + 12-char sha.
- Diffs are formatted first by default (`src/content/format.ts`, js-beautify for HTML/CSS/JS, stdlib for JSON; Markdown untouched; ≤256 KB): both sides or neither. js-beautify over Prettier on purpose — Prettier rejects HTML that browsers accept. Side by side is the default view; `?view=unified`, `?raw=1` switch.
- Storage: `openBlobStore` (`src/storage/index.ts`) picks `local-blob-store.ts` or `s3-blob-store.ts` (`STORAGE_DRIVER=s3`; plain `fetch` + our SigV4 in `sigv4.ts`, checked against AWS's published vectors; no SDK). S3 has no rename: `put` always rewrites the object (fresh LastModified = GC grace), `deleteIfStale` = HEAD then DELETE, `has` throws on anything but 200/404 (readiness relies on it). Backup/restore go through the store for S3. Tests: `tests/helpers/fake-s3.ts` (path-style, re-signs to verify).
- Soft delete → 30-day restore → `runGc` (`src/jobs/gc.ts`, daily via `src/instrumentation.ts` or `pnpm admin gc`). Blob GC skips files younger than 1 h; `put` of existing content refreshes mtime.
- Pg tests: `migrateToLatest(db, { schema })` scopes Kysely's lock table to the test schema.

## Versions
- Staged uploads (`src/domain/uploads.ts`, `uploads` table `0014`): `beginUpload` (declared {path, sha256, size}, same checks as publish, authorizes up front, ≤ 20 open per user, charged to the publish limit, idempotency key unique per user + hash of the *requested* fields). Only contents of the target artifact's own versions count as present (sizes checked): never dedupe against the whole store (existence oracle, size lie) → `putUploadFile` (raw `PUT /api/uploads/<id>/files/<sha>` via `src/mcp/upload-http.ts`, bearer only, body capped at the declared size; or MCP `upload_file`) → `claimUpload` (open→committing with `claimed_at`, exactly one caller; stale claims > 10 min taken over; reads blobs after claiming, real total capped) → `doPublish`/`doUpdate` with `FileInput` bytes and `onCommit: commitHook(id)`, which marks the upload committed **inside the publishing transaction** → `finishUpload` stores the full result. `releaseUpload` only when `isCommitted` is false: nothing after a publish may reopen an upload. GC treats blobs of unexpired, uncommitted uploads as referenced and prunes uploads a day after expiry (24 h TTL).
- Every new version goes through `insertVersion` in `src/domain/artifacts.ts` (row lock → max+1 → `expectedVersion` check → rows → current → search index → audit). Restore (`restoreVersion`) is a new version reusing the old `version_files` blobs, message `Restored from vN`; never move `current_version_id` back.
- `expectedVersion` mismatch → `Conflict` (`conflict: artifact is at vN, not vM`).
- Download: `GET /e/<entity>/a/<artifact>/download?v=N` (session only, viewer+): one file raw, several as ZIP from `src/content/zip.ts` (Node `zlib` only, no zip64).

## UI
- shadcn/ui components live in `src/components/ui/` (owned code; add more with `pnpm dlx shadcn@latest add <name>`). Theme tokens in `src/app/globals.css`; dark mode follows the OS (`@custom-variant dark` = `prefers-color-scheme`), no toggle.
- Page building blocks in `src/web/page.tsx` (Page, PageHeader, Section, SectionGrid, Row/RowList, Field, LinkTabs, AuthCard); client pieces in `src/web/ui.tsx` (ActionForm with toasts + confirm dialog, CopyButton, FormSelect, VersionSelect) and `src/web/topbar.tsx`.
- Forms post to server actions. Use `FormSelect` (Radix Select with `name`) for selects; Radix can't carry an empty value, so "none/all" options use the `NONE` sentinel from `src/web/actions.ts`.
- `cacheComponents` keeps visited pages alive in a hidden `<Activity>` and reveals them unchanged on Back: client state survives navigation. One-time secrets must be retired on hide (see `ActionForm`'s `retired`), and effects re-run on reveal, so make them idempotent.
- Row padding uses `px-(--card-spacing)` so content lines up with card titles.

## Audit log
- Write with `recordAudit` (`src/domain/audit.ts`) in the same transaction as the change. Read via `src/domain/audit-log.ts` only (`listAudit`, `exportAuditCsv`): instance admins see all (`/admin/audit`), entity admins only `entity_id` = theirs (`/e/<slug>/settings/activity`, no IPs). Never through API tokens.
- New actions: add a label in `LABELS` and make sure the prefix is in an `AUDIT_GROUPS` group. New target types: resolve the name in `enrich` (batched via `inChunks`, never per row).
- CSV cells go through `csvCell` (formula-injection safe). Exports are themselves audited. `runGc` prunes events older than `AUDIT_RETENTION_DAYS` and records `audit.pruned`.

## Artifact shares inside projects
- Any artifact (loose or in a project) has its own share list / invites / group grants; `effectiveRole` takes the higher of project and artifact role (`locate` returns both share targets).
- Someone with no role on the project must never learn it exists: `getArtifact` and `listArtifacts` pass `project_id` through `visibleProjectId` (null when hidden), and `listArtifacts({ projectId })` on a hidden project returns `[]`. Build UI/MCP project info from those, never from a raw `artifacts.project_id` read.
- Last-owner protection only for projects and loose artifacts. Moving out of a project needs owner on that project (`ViewerData.canMove`).
- Share UI: **Share** (artifact + project pages, visible to everyone with access) opens a dialog through an intercepted route: `layout.tsx` + `@modal/(.)share/page.tsx` (dialog, `src/web/share-dialog.tsx` + `share-dialog-client.tsx`), `@modal/default.tsx`, `@modal/page.tsx` and `@modal/[...rest]/page.tsx` (render nothing: a soft navigation to the page itself or below it closes the dialog; without `page.tsx` the slot keeps the dialog). Role dropdowns are Radix Selects (native selects fire `change` per arrow key and would save each role passed). A direct load of `/share` renders the full page (`src/web/share-page.tsx`). Both load through `loadShare` (`src/web/share-data.ts`); `canManage` = owners/admins, else read-only. In the dialog your own row and group/domain rows aren't editable (`memberEditable`). Copy link lives in the dialog (no toolbar button).

## Comments
- Domain: `src/domain/comments.ts` (threads one level deep; commenter+ writes; author edits; author/owner deletes; root with replies is blanked, not removed). Bodies render via `src/content/comment-markdown.ts` (no raw HTML, no images, unsafe links dropped) and are the only `dangerouslySetInnerHTML` in the app.
- Selection bridge: `src/content/annotate.ts` is appended to every HTML response on the content host; the viewer accepts its messages only from its own iframe (`event.source`), validated by `src/web/selection.ts`. Never trust message contents beyond prefilling an anchor.
- Anchors: text `{file, quote, prefix?, suffix?}` or image `{file, region: {x, y, w, h}}` (fractions of the image, point = w = h = 0; only a `file` artifact whose file is a raster `image/*` — never SVG, never images inside sites, which have no image page to pin on; `isRegionImage`). The image page (`mediaPage` with an app origin) carries its own small bridge (`regionBridge` in `src/content/file-view.ts`): click/drag posts `ag:region` (validated by `parseRegionMessage`), the panel answers `ag:pins` (numbered open threads + pending pick) after `ag:media-ready`. A region's `anchorFound` = that path is still an image in the viewed version.
- The client panel (`src/web/comments.tsx`) gets server actions as props from the page: client modules can't import the inline `'use server'` functions in `src/web/actions.ts`.
- Agent dispatch queue: `feedback_dispatches` (`0010_feedback_dispatches`) + `src/domain/dispatch.ts` (`enqueueDispatch`, `cancelDispatch`, `listDispatches`, `claimDispatch`, `completeDispatch`) lets commenter+ users queue open threads/batches from the comments panel for editor+ agents via MCP (`list_dispatches`, `claim_dispatch`, `complete_dispatch`) or `ag inbox`/`claim`/`done` with timed claim leases (`60–3600s`).

## Projects
- Rename changes `projects.name` only (slug kept). Archive = `projects.archived_at`: `assertProjectActive` (`src/domain/projects.ts`) refuses new work with `Conflict('project is archived')` in `publishArtifact`, `insertVersion` (inside the row lock, so update + restore) and `moveArtifact` into it. Reading, comments, sharing, tags, move-out and delete stay allowed. Lists hide archived projects (`browseEntity` unless `archived`, MCP `list_projects` unless `include_archived`); `listProjects` itself returns them.
- Browse comment stats: `commentStats` (`src/domain/comments.ts`) = open root threads + newest live comment per artifact, one grouped query; projects sum over the viewer's visible artifacts only.

## Tags
- Domain: `src/domain/tags.ts` (entity-scoped, `name_key` = lowercase for uniqueness; editors set; members create; external collaborators reuse only; admins rename/merge/delete). `matchesTags` is the single all/any filter used by browse and MCP.
- `src/domain/browse.ts` builds the entity list on top of `listProjects`/`listArtifacts` so visibility rules are never duplicated; filters are in-memory, and queries combine title-first ranking with artifact content search from `src/domain/search.ts`.
- Tag counts and editor suggestions only include tags on items the viewer can see (no leaking tag names of hidden projects).

## Search
- Index: `artifact_search` table (`0008_search_index`, `artifact_id` -> current `version_id`, normalized `body_text` extracted by `src/content/search-text.ts` from `.html`/`.htm`/`.md`/`.txt` using `visibleText`/`renderMarkdownBody`, capped at 200 KB). Upserted inside `publishArtifact` / `updateArtifact`, plus lazy backfill in `ensureSearchIndexed`.
- Querying: `src/domain/search.ts` (`omniSearch`, `searchArtifactBodies`, `rankTitleMatch`) authorizes candidates through `listEntities`/`listProjects`/`listArtifacts` first (never leaks hidden/deleted items), uses escaped `LIKE` for ASCII and JS `.toLowerCase().includes` for Unicode, and ranks 5 tiers strictly: exact title/slug (1) -> title prefix (2) -> title word-prefix (3) -> title substring (4) -> content match (5).
- Surfaces: global `⌘K` / `Ctrl+K` palette (`src/web/omni-search.tsx` -> `GET /api/search`), `/e/<slug>` search bar, and the `search` MCP tool.


