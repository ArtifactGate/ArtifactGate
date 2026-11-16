# ArtifactGate — Design

**Date:** 2026-11-16 · **Status:** draft, awaiting approval
**Repo (to create):** `~/Project/ArtifactGate` (own git repo). This doc moves to `docs/specs/` there on creation.
**Reference:** plannotator/artifact-server (MIT/Apache), cloned at `~/Project/open-source/artifact-server` — read for ideas only, no code dependency.

## 1. Intent

A self-hosted artifact server that every coding agent (Claude Code, Codex, Cursor, Copilot, OpenCode…) publishes to over MCP. Agents produce HTML/Markdown plans, mockups, reports; humans view, diff, and comment on them; agents read the comments back.

**Why fresh instead of forking upstream:** owner's decision. Hard requirement driving it: **completely free, no tie to any paid technology** — only hosting may cost money. No WorkOS, no Cloudflare-specific services, no paid SaaS in any code path.

## 2. Goals / non-goals / anti-goals

**Goals (v1)**
1. MCP server: publish, update (new version), list, fetch artifacts; list/read/reply comments.
2. Four access levels: Instance → Entity → Project → Artifact; per-project roles (viewer/commenter/editor/owner); cross-entity sharing.
3. Generic SSO (any OIDC IdP) with tighter Google integration: Google Workspace/Cloud Identity group grants.
4. User management: users, invites, group grants, API tokens.
5. Audit log, viewable/filterable in admin.
6. Viewer: render artifact, switch versions, diff any two versions, copy share link (login required).
7. Comments on artifact versions.
8. Hosting-agnostic: one Docker image runs anywhere (VPS, Compose, k8s).

**Non-goals (v1)** — see TODO list (§11): public anonymous links, OAuth for MCP, S3/GCS/Azure storage, MySQL/MariaDB/MSSQL/Oracle, SMTP invite emails, CLI, live agent push feedback, git export.

**Anti-goals** (failure even if it works)
- Any required paid service or vendor-locked SDK.
- Artifact HTML executing on the app origin (would steal sessions).
- A group grant admitting someone who didn't prove Google identity.
- Overwriting or losing a past version.

## 3. Constraints

- Runs on owner's k3s homelab and any generic host. Multi-arch image (amd64 + arm64) per `common-tech/tech-standard/multi-arch-images.md`.
- Held to `common-tech/tech-standard/security.md`, `auth-hardening.md` (SSO bound to `(iss, sub)`), `web-xss-defense.md`, `outbound-fetch.md`, `ci-supply-chain.md`.
- **Two origins required:** app origin (`artifactgate.example.com`) and wildcard content origin (`*.content.example.com`, or separate registrable domain preferred). Deployment needs one extra wildcard DNS + TLS cert.
- Google group sync requires a domain the company controls (Workspace or free Cloud Identity) and a one-time admin grant of a service account with read-only groups scope.

## 4. Approaches considered

| | Approach | Trade-off | Verdict |
|---|---|---|---|
| A | Fork upstream, add group sync + admin UI | Fastest; carries fork; upstream already free | Not chosen |
| **B** | **Fresh build on common-tech stack** | Full control, matches owner's other projects; must rebuild publishing, versioning, isolation, comments | **Chosen by owner** |
| C | Upstream + Authentik in front | Authentik can't read Google group membership; upstream ignores groups claim | Ruled out |

## 5. Stack (decided)

- **Next.js (App Router) + TypeScript**, one app serving UI, REST API, MCP endpoint, and content host (by `Host` header).
- **`openid-client`** (panva, OpenID-certified) for browser login, with our own server-side sessions. *Changed 2026-11-16 with owner's approval from NextAuth: runtime-added IdPs, custom admission rules and (iss,sub) binding fit poorly into NextAuth callbacks/adapters, and next-auth v5 is still beta.*
- **Kysely** as the DB adapter layer. `DB_DIALECT=postgres|sqlite` + `DATABASE_URL` in `.env`. One query code path; dialect selected at startup. Kysely migrations (TS files written in portable SQL subset; dialect branches only where unavoidable). *Divergence from `common-tech/postgres-client.md` (raw `pg` + `.sql` migrations) is deliberate — multi-dialect is a requirement. Note it in common-tech.*
- **Storage:** `BlobStore` interface; v1 implementation = local filesystem (`STORAGE_DRIVER=local`, `STORAGE_PATH`). Content-addressed (sha256) so versions dedupe and are immutable.
- **MCP:** official `@modelcontextprotocol/sdk`, Streamable HTTP transport at `/mcp`.
- **Logs:** application logs = structured JSON to stdout (pino); audit log = DB table.

## 6. Domain model

- **User**: id, email, name, avatar, status (active/deactivated), is_instance_admin, created_at.
- **Identity**: (provider_id, issuer, subject) → user. Login binds on `(iss, sub)`, never email alone. First login with no identity matches an existing user only via a pending invite/grant for that verified email.
- **IdentityProvider**: id, kind (`google` | `oidc`), display name, issuer, client_id, client_secret (encrypted at rest with `APP_SECRET`), enabled. Configured in admin UI; env can seed one (bootstrap).
- **Entity**: id, slug, name, linked_domains[] (e.g. `yourco.com`; verified-email logins from Google with that domain auto-join as member), allowed_idps[] (subset of instance IdPs), allow_external_sharing (default true), created_by. Created by instance admins only. Context boundary: every project belongs to exactly one entity, forever.
- **EntityMember**: entity, user, role (`admin` | `member`), source (`direct` | `domain` | `group:<grant_id>`). A user can be in many entities.
- **Project**: id, entity, slug (unique within entity), name, created_by.
- **Shareable** (concept): either a Project or a *loose* Artifact (one with no project). Sharing, invites, and group grants all target a shareable; one code path.
- **ShareMember**: shareable (type + id), user, role (`viewer` | `commenter` | `editor` | `owner`), source (`direct` | `group:<grant_id>`). The user need **not** be a member of the entity → that's an *external collaborator* (guest): sees only shareables shared with them, never the entity's other content or member list.
- **GroupGrant**: scope (`entity` | `project` | `artifact`), target id, google_group_email, role, created_by. Entity-scope grants make group members entity members; others give share roles. Members materialized with source `group`.
- **Invite**: email, scope (`entity` | `project` | `artifact`), target id, role, token, expires_at, accepted_at. No email sending in v1: inviter copies the link.
- **Artifact**: id, entity, project (nullable), slug (unique within entity), title, kind (`html` | `markdown`), created_by, current_version_id, deleted_at.
  - In a project → access = project's sharing (project is the grouping + sharing unit).
  - Loose (project null) → own sharing list; creator = owner.
  - Moving loose → project: adopts project sharing (own list dropped, audited). Project → loose: creator becomes owner, list starts fresh. Moves only within the same entity.
- **Tag**: id, entity, name (case-insensitive unique per entity, e.g. `design`, `q4`). Entity-scoped so tags don't leak across entities.
- **ProjectTag / ArtifactTag**: many-to-many. Anyone with editor+ on the target can add/remove tags; entity members can create new tags by typing them. Entity admins can rename/merge/delete tags.
- **Version**: id, artifact, number (1..n, monotonic), created_by (user or token), message, created_at. Immutable.
- **VersionFile**: version, path, blob_sha256, size, content_type. Entry file = `index.html` or `index.md`.
- **Comment**: id, artifact, version, parent_id (thread), author, body (markdown, sanitized), anchor (nullable: `{file, quote, prefix, suffix}` text-quote selector), resolved_at, created_at.
- **ApiToken**: user, name, hashed token (sha256 of random 32B; shown once), scopes (`read` | `write`), project restriction (optional), last_used_at, expires_at.
- **AuditEvent**: id, at, actor (user/token/system), action, target_type, target_id, project, ip, metadata JSON.

## 7. Key behaviors

### 7.1 Login & SSO
- Login page lists enabled IdPs. Any OIDC IdP: issuer + client id/secret; Auth.js generic OIDC with PKCE + nonce.
- Google provider is a normal OIDC IdP plus optional **group sync** settings: service-account JSON (encrypted), Workspace customer/domain.
- Admission rules at login (first match wins): existing identity → that user; pending invite (entity or project) for verified email → create user; **Google login only:** email in any GroupGrant group, or email domain in an entity's `linked_domains` → create user + entity/project memberships; else deny. A user with zero memberships sees an empty home ("ask someone to share a project").
- Entity's `allowed_idps` restricts which IdPs grant *entity membership*; external collaborators may use any enabled instance IdP.
- Require `email_verified=true` for any email-based admission (divergence from upstream, which doesn't check).
- **Account linking across IdPs:** never automatic by email. A user signing in via a new IdP whose verified email matches an existing user is denied with a message to sign in the usual way and link the new IdP from their profile page ("Linked accounts", v1). Prevents email-based takeover per `auth-hardening.md`.
- Instance-level invite (`Invite.project = null`) admits a plain user with no project access; `role` is null. Instance admin is only granted by another instance admin in the UI.
- First admin: `BOOTSTRAP_ADMIN_EMAIL` env; first login with that verified email becomes instance admin.
- Sessions: server-side rows (sha256 of a random cookie value), absolute TTL 7 days, idle TTL 24 h, cookie HttpOnly + SameSite=Lax + Secure on https; revoked on logout, deactivation, and per-user "sign out everywhere".

### 7.2 Google group sync
- API: **Admin SDK Directory API** (free on every Workspace / Cloud Identity edition). *Not* the Cloud Identity Groups transitive methods — verified 2026-11-16 they require Workspace Enterprise or Cloud Identity Premium (paid), which violates the free requirement.
- Auth: service account with domain-wide delegation, scope `admin.directory.group.readonly`, impersonating an admin user → config needs `GOOGLE_ADMIN_SUBJECT` (admin email) besides the SA JSON.
- On Google login: `members.hasMember(groupKey, userEmail)` per GroupGrant group (covers nested groups, same-domain only).
- Periodic job (default every 15 min, `GROUP_SYNC_INTERVAL`): for each GroupGrant, `members.list` and expand nested groups ourselves (cycle-safe, depth cap 10); add/remove group-sourced EntityMembers/ShareMembers. Removal revokes access; direct memberships untouched.
- Limitation: members outside the company domain (e.g. external gmail in the group) aren't resolvable for nested checks; they're admitted only if a direct member of the granted group, otherwise invite individually.
- Group-sourced access only applies to users whose identity is from the Google IdP.
- Sync failures: keep last-known state, log + audit `group_sync.failed`, retry with backoff (`retry-backoff.md`). Never mass-revoke on API error.
- Job runs in-process (single replica v1). `ponytail:` in-process timer; move to a leader-locked job if running >1 replica.

### 7.3 Publishing
- MCP `publish_artifact(entity, project?, title, files[] | content, kind, tags?, message?)` → creates artifact + version 1; no project = loose artifact (caller = owner); unknown project name = project auto-created (caller = owner). `update_artifact(artifact, files|content, message?)` → new version. Files sent inline (base64/text) — size cap per request (`MAX_UPLOAD_BYTES`, default 25 MB) and per file.
- Allowed file types whitelist: html, htm, md, css, js, json, svg, png, jpg, jpeg, gif, webp, woff2, txt. Paths normalized; reject `..`, absolute, backslashes, control chars.
- Same REST endpoints for the web UI.
- Every version write is one DB transaction after blobs are durable; audit `artifact.published` / `artifact.versioned`.

### 7.4 Content isolation & viewing
- Viewer page on app origin embeds a sandboxed iframe pointing at `https://v-<versionId>.<CONTENT_DOMAIN>/t/<token>/<path>`.
- **No cookies on the content host.** Third-party cookies in an opaque-origin sandboxed iframe are blocked by Safari/Firefox, so the token lives in the URL path prefix; relative subresource URLs inherit it automatically. Token = HMAC(`APP_SECRET`, versionId + userId + expiry), TTL 12h (viewer re-mints on reload). Content host serves only blobs of that version and rejects tokens for other versions. `Referrer-Policy: no-referrer` so tokens don't leak outbound. Revocation granularity = token TTL (accepted ceiling).
- Content domain should be a separate registrable domain. A subdomain of the app's own domain is weaker: content is also served with a CSP `sandbox` (opaque origin, so it can't set cookies even when opened top-level), but a shared parent domain still lets other same-site code toss cookies. *(Corrected 2026-11-17 after Phase 3 review.)*
- Markdown: rendered server-side to HTML (markdown-it, raw HTML disabled, then sanitize) and served from the content host too.
- Content host headers: strict CSP (no access to app origin), `X-Content-Type-Options: nosniff`, never sets or reads cookies.
- iframe `sandbox="allow-scripts allow-popups"` (no `allow-same-origin` with app).

### 7.5 Diff
- Viewer "Diff" tab: pick two versions. File list marks added/removed/changed. Text files: line diff (unified or side-by-side, `diff` npm lib, rendered on app origin as escaped text — never as HTML). Images: before/after side by side. Markdown: source diff.

### 7.6 Comments
- Threads on an artifact version; optional text-quote anchor captured from a selection in the iframe (postMessage from a small injected script on the content host → viewer; viewer validates origin).
- Comments carry forward visually to later versions as "on v3" when the anchor no longer matches.
- Resolve/reopen; edit/delete own; project owners and entity admins delete any.
- MCP: `list_comments(artifact, unresolved_only?)`, `reply_comment`, `resolve_comment`.
- Comment body markdown sanitized; rendered on app origin with escaping per `web-xss-defense.md`.

### 7.7 Access levels & roles

Four levels: **Instance → Entity → Project → Artifact**.

```
Instance            instance admin: everything (IdPs, entities, all users, full audit)
└─ Entity           entity admin: all projects/artifacts/members in the entity
   ├─ Project       grouping + sharing unit; any entity member can create one → owner
   │  └─ Artifact   uses the project's sharing
   └─ Artifact      loose (no project): own sharing list; creator = owner
```

Roles on a shareable (project or loose artifact):
| Action | viewer | commenter | editor | owner |
|---|---|---|---|---|
| View, diff | ✓ | ✓ | ✓ | ✓ |
| Comment | | ✓ | ✓ | ✓ |
| Publish/update artifacts, edit tags | | | ✓ | ✓ |
| Delete, move, share (members, group grants, invites), rename | | | | ✓ |

- **Entity admin** acts as owner on every project and artifact in the entity without being listed, manages entity members, entity group grants, linked domains, tags, `allow_external_sharing`, and sees the entity audit log. Can remove any external collaborator.
- **Entity member** can create projects and loose artifacts in that entity (UI or MCP) and sees only shareables they're a member of — no implicit entity-wide visibility; owners share explicitly.
- **External collaborator** (shared from outside the entity): only their shared projects/artifacts; cannot create anything in that entity; cannot be made owner. Sharing to non-entity emails is blocked when the entity sets `allow_external_sharing=false`.
- **Instance admin**: creates entities, assigns first entity admin, manages IdPs, deactivates users globally, full audit log.
- MCP calls name projects as `entity/project`; `list_projects` returns all projects the token's user can see across entities.

Audit log visibility: instance admin = all; entity admin = their entity; project owner = their project.

**Delete = soft delete.** Artifact gets `deleted_at`; hidden from lists/MCP, blobs kept, restorable by project owner or entity admin for 30 days. After that (or on instance-admin "purge"), a daily GC job removes rows and blobs whose sha256 is no longer referenced by any VersionFile. Audit keeps the event.

### 7.7b Tags & browsing
- Projects and artifacts carry zero or more entity-scoped tags.
- Entity home: one list mixing projects and loose artifacts the user can see, filterable by multiple tags (match **all** selected tags by default, toggle to **any**), plus text search on title and sort by updated. Artifacts inside a project don't inherit the project's tags for filtering (simple, predictable); a "include artifacts in matching projects" toggle covers that case.
- Cross-entity "Shared with me" view for external collaborators and multi-entity users.
- MCP: `list_projects(entity?, tags?)`, `list_artifacts(entity?, project?, tags?, match?)`, `set_tags(target, tags[])`.

### 7.8 MCP auth
- Personal API tokens as `Authorization: Bearer ag_…`. Token inherits user's roles, optionally narrowed by scope/project. Deactivating a user kills their tokens.
- Admin UI shows per-client config snippets (Claude Code, Codex, Cursor) for the `/mcp` URL + header.

### 7.9 Audit log
- Events: login success/failure, user created/deactivated, invite created/accepted, grant added/removed, group sync membership changes, token created/revoked, artifact published/versioned/deleted, comment created/deleted, IdP changes.
- Admin view: filter by actor, action, project, date range; CSV export.
- Retention: `AUDIT_RETENTION_DAYS` (default 365), pruned daily.
- Viewing artifacts is **not** audited per-view in v1 (volume); noted in TODO.

## 8. Configuration (.env)

```
APP_URL=https://artifactgate.example.com
CONTENT_DOMAIN=content.example.com
APP_SECRET=                     # 32B+, signs content tokens, encrypts IdP secrets
DB_DIALECT=postgres             # postgres | sqlite
DATABASE_URL=postgres://...     # or file:./data/artifactgate.db
STORAGE_DRIVER=local
STORAGE_PATH=./data/blobs
BOOTSTRAP_ADMIN_EMAIL=
ALLOWED_EMAIL_DOMAINS=          # optional
GROUP_SYNC_INTERVAL=15m
MAX_UPLOAD_BYTES=26214400
AUDIT_RETENTION_DAYS=365
# optional bootstrap IdP (otherwise configure in admin UI)
OIDC_ISSUER= OIDC_CLIENT_ID= OIDC_CLIENT_SECRET=
```
Secrets support `<NAME>_FILE` for k8s/Docker secrets. Startup validates config and refuses to start on missing/invalid values.

## 9. Deployment

- One multi-arch image; `docker-compose.yml` (app + Postgres, or app alone on SQLite); plain k8s manifests (Deployment, PVC, Service, Ingress with wildcard host). Migrations run on startup.
- Health: `/healthz` (process), `/readyz` (DB + storage).
- Rate limits on login, token auth, and publish (in-memory v1, per `auth-hardening.md`).

## 10. Testing

- Vitest. DB tests run against both SQLite and Postgres (Postgres via Docker in CI) — same suite, dialect from env.
- Stub OIDC server in tests (real HTTP, no module mocks) — idea from upstream.
- Group sync tested against a fake Groups API HTTP server.
- Playwright smoke: login → publish via MCP → view → diff → comment → agent reads comment.
- Security tests: content host refuses other versions' tokens, path traversal rejected, app cookies never sent to content host.

## 11. TODO (post-v1)

- **DB adapters:** MySQL, MariaDB, Microsoft SQL Server, Oracle.
- **Storage drivers:** S3-compatible, Google Cloud Storage, Azure Blob (upstream has all three to reference).
- OAuth 2.1 for MCP (spec-native login instead of tokens).
- SMTP invite emails.
- CLI (`artifactgate publish ./dir`).
- Live agent feedback push (comments → running agent session).
- Git export of artifact history.
- Per-view audit events / view analytics.
- Multi-replica: leader-locked jobs, shared rate limiter.
- Public anonymous links (explicitly skipped).
- Per-entity custom IdPs (entity admins bring their own SSO).

## 12. Calls made by Claude (please check)

- Next.js + openid-client + Kysely + pino; local disk storage in v1.
- MCP auth = personal API tokens in v1; OAuth later.
- Invites are copy-a-link, no SMTP in v1.
- Group grants admit only Google-authenticated identities; `email_verified` required.
- Group sync every 15 min, never mass-revoke on API error.
- Comments anchor by text quote; carry forward across versions.
- Viewing isn't audited per view in v1.
- Allowed upload types whitelist (§7.3).
- Google sync via Directory API + admin impersonation (paid Cloud Identity transitive API avoided).
- Content auth via token in URL path, no cookies; 12h TTL.
- Cross-IdP linking only from an authenticated profile page; never auto by email.
- Instance invites create plain users; instance admin granted only in UI.
- Soft delete, 30-day restore, then GC of unreferenced blobs.
- Entity members see only projects shared with them (no implicit entity-wide visibility); entity admins see all.
- Only instance admins create entities; external collaborators can't be project owners.
- IdPs configured at instance level; entities pick allowed ones. Per-entity custom IdP = TODO.
- MCP project addressing `entity/project`; new name on publish auto-creates the project.
- Tags are entity-scoped; editors tag, entity admins rename/merge/delete; filters default to match-all.
- Artifacts in a project don't inherit project tags for filtering (toggle available).
- Moving an artifact into a project replaces its own sharing list with the project's.

## 13. Left to the builder

Exact UI layout and styling; table/column naming; pagination details; MCP tool argument naming beyond §7.3/7.6; choice of diff/markdown libs within the constraints above.
