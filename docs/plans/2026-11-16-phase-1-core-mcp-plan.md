# ArtifactGate Phase 1 — Core + MCP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A running Next.js app where an agent with a bearer token publishes, versions, lists, and fetches HTML/Markdown artifacts over MCP, stored on Postgres or SQLite (chosen by `.env`) and local disk, with role-based access and audit records.

**Architecture:** One Next.js (App Router) TypeScript app. Pure domain modules in `src/domain/` take a `Ctx { db, blobs, config }` and an `Actor`, so they're testable without HTTP. Kysely is the DB adapter: one query code path, dialect picked at startup. MCP is a thin layer in `src/mcp/` over the domain, mounted at `app/mcp/route.ts`.

**Tech Stack:** Node 24 LTS, pnpm, Next.js (latest stable), TypeScript strict, Kysely + `pg` + `better-sqlite3`, `@modelcontextprotocol/sdk`, `zod`, `pino`, Vitest.

**Spec:** `~/Project/tasks/ArtifactGate/2026-11-16-artifactgate-design.md` (§5, §6, §7.3, §7.7, §7.8, §7.9, §8 apply to this phase).

## Global Constraints

- No paid or vendor-locked dependency in any code path.
- `DB_DIALECT=postgres|sqlite` + `DATABASE_URL`; every query works on both. Portable types only: ids `text` (`crypto.randomUUID()`), timestamps `text` ISO-8601 UTC (`new Date().toISOString()`), booleans `integer` 0/1, JSON `text`.
- Secrets accept `<NAME>` or `<NAME>_FILE` (not both). Startup refuses invalid config.
- Roles: `viewer` < `commenter` < `editor` < `owner`. Entity roles: `admin` | `member`.
- Allowed upload extensions: html, htm, md, css, js, json, svg, png, jpg, jpeg, gif, webp, woff2, txt. `MAX_UPLOAD_BYTES` default 26214400.
- API tokens: `ag_` + base64url(32 random bytes); store sha256 hex only; shown once.
- Versions immutable; blobs content-addressed by sha256 hex.
- Follow `~/Project/common-tech/tech-standard/security.md` and `auth-hardening.md`.
- Every test suite runs on both dialects: `pnpm test` (sqlite) and `pnpm test:pg` (postgres via `docker compose -f docker-compose.dev.yml up -d`).

## Review Focus

1. Path traversal / odd paths in uploaded files (`../x`, `/etc/passwd`, `a\\b`, `a//b`, NUL, `.` segments, unicode lookalikes) → rejected with `InvalidInput`, nothing written. Test in Task 5.
2. Same file content across versions/artifacts → one blob on disk, both versions read correctly; a crash between blob write and DB commit leaves no half-version. Test in Tasks 3 + 5.
3. External collaborator / non-member guessing an artifact or project id → `NotFound` (not `Forbidden`, avoids existence leak). Test in Task 4.
4. Revoked, expired, or deactivated-user token → 401 on MCP; `last_used_at` updated only on success. Test in Task 6.
5. Concurrent `update_artifact` on the same artifact → version numbers unique and gapless (unique constraint + retry). Test in Task 5.

---

### Task 1: Repo scaffold, config loader

**Files:**
- Create: `~/Project/ArtifactGate/` (git init, Next.js app via `pnpm create next-app` — TS, App Router, no Tailwind decision needed yet, src dir), `.env.example` (spec §8 values), `docker-compose.dev.yml` (postgres:17 on 5432 for tests), `vitest.config.ts`, `CLAUDE.md`, `README.md`, `docs/specs/2026-11-16-artifactgate-design.md` (copy of spec)
- Create: `src/config.ts`
- Test: `tests/config.test.ts`

**Interfaces:**
- Produces: `type Config = { appUrl: string; contentDomain: string; appSecret: string; db: { dialect: 'postgres'|'sqlite'; url: string }; storage: { driver: 'local'; path: string }; bootstrapAdminEmail?: string; maxUploadBytes: number; auditRetentionDays: number }`; `loadConfig(env: NodeJS.ProcessEnv): Config` (throws `ConfigError` listing every problem).

- [ ] **Step 1: Write failing tests** — `loads minimal valid env`; `reads APP_SECRET_FILE`; `rejects both APP_SECRET and APP_SECRET_FILE`; `rejects APP_SECRET shorter than 32 bytes`; `rejects DB_DIALECT=mysql with message naming allowed values`; `defaults maxUploadBytes to 26214400 and auditRetentionDays to 365`; `collects multiple errors in one ConfigError`.
- [ ] **Step 2:** `pnpm vitest run tests/config.test.ts` → FAIL (module missing).
- [ ] **Step 3:** Implement `loadConfig` with zod.
- [ ] **Step 4:** Re-run → PASS.
- [ ] **Step 5:** Write `CLAUDE.md` (stack, commands, dual-dialect rule, link to spec). Commit `feat: scaffold app and config loader`.

### Task 2: DB adapter + schema migration

**Files:**
- Create: `src/db/index.ts`, `src/db/types.ts`, `src/db/migrations/0001_core.ts`, `src/db/migrate.ts`, `tests/helpers/test-db.ts`
- Test: `tests/db.test.ts`

**Interfaces:**
- Produces: `createDb(cfg: Config['db']): Kysely<DB>` (pg `Pool` or `better-sqlite3`; sqlite sets `PRAGMA foreign_keys=ON; journal_mode=WAL`); `migrateToLatest(db): Promise<void>` (Kysely `Migrator` with static provider — no fs scan, works when bundled); `testDb(): Promise<{ db; cleanup }>` (sqlite = temp file, pg = fresh schema per test file chosen by `TEST_DB_DIALECT`).
- `DB` tables (spec §6, Phase-1 subset): `users(id, email unique lower, name, status, is_instance_admin, created_at)`, `entities(id, slug unique, name, allow_external_sharing, created_by, created_at)`, `entity_members(entity_id, user_id, role, source, created_at; pk entity_id+user_id)`, `projects(id, entity_id, slug, name, created_by, created_at; unique entity_id+slug)`, `artifacts(id, entity_id, project_id null, slug, title, kind, created_by, current_version_id null, created_at, updated_at, deleted_at null; unique entity_id+slug)`, `versions(id, artifact_id, number, created_by_user, created_by_token null, message null, created_at; unique artifact_id+number)`, `version_files(version_id, path, blob_sha256, size, content_type; pk version_id+path)`, `share_members(target_type 'project'|'artifact', target_id, user_id, role, source, created_at; pk target_type+target_id+user_id)`, `api_tokens(id, user_id, name, token_hash unique, scope 'read'|'write', entity_id null, project_id null, last_used_at null, expires_at null, revoked_at null, created_at)`, `audit_events(id, at, actor_type, actor_id null, action, target_type null, target_id null, entity_id null, ip null, metadata text)`. Index `audit_events(at)`, `audit_events(entity_id, at)`, `artifacts(project_id)`.

- [ ] **Step 1: Failing tests** — `migrates empty db`; `migrate is idempotent`; `enforces unique artifacts(entity_id, slug)`; `enforces foreign key versions.artifact_id`; `roundtrips ISO timestamp text and 0/1 boolean`.
- [ ] **Step 2:** Run on both dialects → FAIL.
- [ ] **Step 3:** Implement. Migration uses only Kysely schema builder; no dialect branches unless a test proves one is needed.
- [ ] **Step 4:** `pnpm test` and `pnpm test:pg` → PASS.
- [ ] **Step 5:** Commit `feat: kysely adapter for postgres and sqlite with core schema`.

### Task 3: Blob store

**Files:**
- Create: `src/storage/blob-store.ts`, `src/storage/local-blob-store.ts`
- Test: `tests/storage.test.ts`

**Interfaces:**
- Produces: `interface BlobStore { put(bytes: Uint8Array): Promise<string /* sha256 hex */>; get(sha: string): Promise<Uint8Array | null>; has(sha: string): Promise<boolean> }`; `createBlobStore(cfg: Config['storage']): BlobStore`. Layout: `<path>/<sha[0..2]>/<sha>`; write to temp file in same dir then `rename` (atomic); `put` of existing sha is a no-op.

- [ ] **Step 1: Failing tests** — `put returns sha256 hex of content`; `get returns same bytes`; `put twice same content writes one file`; `get unknown sha returns null`; `get rejects non-hex sha (no path escape)`.
- [ ] **Step 2–4:** Fail → implement → pass.
- [ ] **Step 5:** Commit `feat: content-addressed local blob store`.

### Task 4: Actors, access control, audit

**Files:**
- Create: `src/domain/ctx.ts`, `src/domain/errors.ts`, `src/domain/access.ts`, `src/domain/audit.ts`, `src/domain/entities.ts`
- Test: `tests/access.test.ts`

**Interfaces:**
- Produces:
  - `type Ctx = { db: Kysely<DB>; blobs: BlobStore; config: Config; log: pino.Logger }`
  - `type Actor = { userId: string; tokenId?: string; tokenScope?: 'read'|'write'; tokenEntityId?: string; tokenProjectId?: string; ip?: string }`
  - Errors: `NotFound`, `Forbidden`, `InvalidInput(message, field?)`, `Conflict` (all extend `DomainError` with `code`).
  - `type Role = 'viewer'|'commenter'|'editor'|'owner'`; `roleAtLeast(role: Role|null, min: Role): boolean`
  - `effectiveRole(ctx, actor, target: { type: 'project'|'artifact'; id: string }): Promise<Role|null>` — rules: instance admin → owner; entity admin of target's entity → owner; artifact in a project → project's share_members; loose artifact → its own share_members; token narrowed by entity/project → null outside scope; token scope `read` caps at `viewer`; user `status != 'active'` → null.
  - `requireRole(ctx, actor, target, min): Promise<void>` — throws `NotFound` when role is null, `Forbidden` when role exists but below `min`.
  - `isEntityMember(ctx, userId, entityId): Promise<'admin'|'member'|null>`
  - `recordAudit(ctx, e: { actor: Actor|'system'; action: string; targetType?: string; targetId?: string; entityId?: string; metadata?: object }, trx?: Transaction<DB>): Promise<void>`
  - `createEntity(ctx, actor, { slug, name }): Promise<{ id: string }>` (instance admin only); `addEntityMember(ctx, actor, entityId, userId, role)` (instance admin or entity admin).

- [ ] **Step 1: Failing tests** (seed helper creates users/entities/projects directly in DB):
  - `instance admin is owner everywhere`
  - `entity admin is owner on every project and loose artifact in entity, nothing in other entity`
  - `project member role applies to artifacts in that project`
  - `loose artifact uses its own share list; project share list doesn't leak to it`
  - `external collaborator (not entity member) with project viewer sees project, NotFound on other projects`
  - `non-member gets NotFound, viewer asking for editor gets Forbidden`
  - `read-scoped token caps editor at viewer`; `project-narrowed token gets null for other project`
  - `deactivated user gets null`
  - `createEntity by non-admin throws Forbidden; writes audit 'entity.created'`
- [ ] **Step 2–4:** Fail → implement → pass on both dialects.
- [ ] **Step 5:** Commit `feat: role resolution across instance/entity/project/artifact`.

### Task 5: Projects, artifacts, versions (publish/update/list/get)

**Files:**
- Create: `src/domain/paths.ts`, `src/domain/projects.ts`, `src/domain/artifacts.ts`, `src/domain/slug.ts`
- Test: `tests/paths.test.ts`, `tests/artifacts.test.ts`

**Interfaces:**
- Consumes: Task 3 `BlobStore`, Task 4 `requireRole`, `isEntityMember`, `recordAudit`.
- Produces:
  - `normalizeFilePath(p: string): string` — throws `InvalidInput`; rejects empty, absolute, `\`, NUL/control chars, `.`/`..` segments, empty segments, >255 chars, extension not in whitelist. `contentTypeFor(path): string`.
  - `type FileInput = { path: string; content: string; encoding: 'utf8'|'base64' }`
  - `slugify(title: string): string`; unique within entity by suffixing `-2`, `-3`.
  - `createProject(ctx, actor, { entityId, name, slug? }): Promise<Project>` — entity member (not external), creator → owner share_member; audit `project.created`.
  - `resolveProject(ctx, actor, { entitySlug, projectSlug, createIfMissing }): Promise<Project>`.
  - `publishArtifact(ctx, actor, { entityId, projectId?: string, title, kind: 'html'|'markdown', files: FileInput[] , message? }): Promise<{ artifact: Artifact; version: Version }>` — if project: requires editor on project; if loose: requires entity membership and creator becomes owner share_member. Entry file must be `index.html` (html) or `index.md` (markdown); a single `content` from MCP is mapped to that by the MCP layer.
  - `updateArtifact(ctx, actor, { artifactId, files, message? }): Promise<Version>` — editor+; version number = max+1 inside transaction; on unique-violation retry up to 3 times.
  - `listArtifacts(ctx, actor, { entityId?, projectId? }): Promise<ArtifactSummary[]>` — only those with role ≥ viewer, excludes `deleted_at`.
  - `getArtifact(ctx, actor, { artifactId, version?: number }): Promise<{ artifact; version; files: { path; contentType; size; sha256 }[] }>`; `readArtifactFile(ctx, actor, { artifactId, version?, path }): Promise<{ bytes: Uint8Array; contentType }>`.
  - Write order: validate all → `blobs.put` each → single DB transaction (artifact/version/version_files/current_version_id/audit). Total decoded size > `maxUploadBytes` → `InvalidInput` before any write.

- [ ] **Step 1: Failing tests (paths)** — table test: accepts `index.html`, `assets/app.js`, `docs/readme.md`; rejects `../a.html`, `/a.html`, `a\\b.html`, `a//b.html`, `./a.html`, `a.exe`, `a\u0000.html`, 256-char name.
- [ ] **Step 2: Failing tests (artifacts)**
  - `publish html into project creates v1 with files`
  - `publish loose artifact makes creator owner`
  - `publish without index.html → InvalidInput`
  - `oversized upload → InvalidInput and no blob written`
  - `update creates v2; v1 files unchanged and readable`
  - `identical file in v1 and v2 stored once (same sha)`
  - `20 concurrent updates yield numbers 2..21 with no gaps` (sqlite: sequential under WAL is fine; pg: real concurrency)
  - `viewer cannot publish (Forbidden); non-member gets NotFound`
  - `external collaborator can't publish loose artifact into entity (Forbidden)`
  - `list returns only visible, excludes soft-deleted`
  - `audit rows artifact.published / artifact.versioned written in same transaction`
- [ ] **Step 3–5:** Fail on both dialects → implement → pass.
- [ ] **Step 6:** Commit `feat: publish, version, list, read artifacts`.

### Task 6: API tokens

**Files:**
- Create: `src/auth/tokens.ts`
- Test: `tests/tokens.test.ts`

**Interfaces:**
- Produces: `createApiToken(ctx, actor, { name, scope, entityId?, projectId?, expiresAt? }): Promise<{ id; token /* plaintext, once */ }>`; `authenticateBearer(ctx, header: string|null, ip?: string): Promise<Actor|null>` (constant-time compare on hash lookup; null on missing/malformed/revoked/expired/inactive user; updates `last_used_at` only on success); `revokeApiToken(ctx, actor, tokenId)`. Audit `token.created`, `token.revoked`.

- [ ] **Step 1: Failing tests** — `token format ag_ + 43 base64url chars`; `db stores only sha256`; `valid token → actor with scope`; `revoked → null`; `expired → null`; `deactivated user → null`; `malformed header → null`; `last_used_at unchanged on failure`.
- [ ] **Step 2–4:** Fail → implement → pass.
- [ ] **Step 5:** Commit `feat: hashed personal API tokens`.

### Task 7: MCP endpoint

**Files:**
- Create: `src/mcp/server.ts`, `src/app/mcp/route.ts`, `src/runtime.ts` (lazy singleton `getCtx()`: loadConfig → createDb → migrateToLatest → createBlobStore → pino)
- Test: `tests/mcp.test.ts`

**Interfaces:**
- Consumes: Tasks 4–6.
- Produces: `buildMcpServer(ctx: Ctx, actor: Actor): McpServer`; route handles POST/GET/DELETE on `/mcp`, stateless Streamable HTTP (use the SDK's web-standard Streamable HTTP transport; confirm class name against the installed SDK version), 401 with `WWW-Authenticate: Bearer` when `authenticateBearer` returns null.
- Tools (zod input schemas; names fixed):
  - `list_entities()` → entities where user is member or has any share.
  - `list_projects({ entity })`
  - `list_artifacts({ entity, project? })`
  - `publish_artifact({ entity, project?, title, kind, content?, files?, message? })` — exactly one of `content`/`files`; `content` → single `index.html`/`index.md`; unknown `project` auto-created. Returns `{ artifact_id, version, entity, project, url }` where `url = ${appUrl}/a/${artifact_id}`.
  - `update_artifact({ artifact_id, content?, files?, message? })`
  - `get_artifact({ artifact_id, version? })` → metadata + file list + entry file text if text.
  - `read_artifact_file({ artifact_id, version?, path })` → text or base64.
  - Domain errors map to MCP tool errors with `code` + message; `NotFound` and `Forbidden` messages never include other users' data.

- [ ] **Step 1: Failing tests** — use the SDK `Client` with in-memory transport against `buildMcpServer`: `publish then get roundtrip`; `update returns version 2`; `content and files both given → error`; `read-scope token publish → Forbidden error`. One HTTP test calling the route handler directly with `Request`: `no bearer → 401 with WWW-Authenticate`.
- [ ] **Step 2–4:** Fail → implement → pass.
- [ ] **Step 5:** Manual check: `pnpm dev`, add server to Claude Code (`claude mcp add --transport http artifactgate http://localhost:3000/mcp --header "Authorization: Bearer <token>"`), publish an HTML file, list it. Record result in todo.md review.
- [ ] **Step 6:** Commit `feat: MCP server over streamable HTTP`.

### Task 8: Admin bootstrap CLI

Needed until Phase 2 adds login; stays as operator recovery tool.

**Files:**
- Create: `scripts/admin.ts` (run via `pnpm admin <cmd>` using `tsx`)
- Test: `tests/admin-cli.test.ts`

**Interfaces:**
- Commands: `create-admin --email <e> [--name]` (instance admin user, idempotent); `create-entity --slug --name --admin-email`; `create-token --email --name [--scope write] [--entity slug]` (prints token once); `migrate`.
- Each command calls domain functions with a system actor; audit actor `system`.

- [ ] **Step 1: Failing tests** — invoke exported `run(argv, ctx)`: `create-admin twice yields one user`; `create-token prints ag_ token that authenticates`; `unknown command exits non-zero with usage`.
- [ ] **Step 2–4:** Fail → implement → pass.
- [ ] **Step 5:** README "Quick start": compose up → `pnpm admin migrate` → `create-admin` → `create-entity` → `create-token` → add MCP to agent. Commit `feat: admin bootstrap CLI`.

### Task 9: Phase wrap-up

- [ ] **Step 1:** `pnpm lint && pnpm typecheck && pnpm test && pnpm test:pg` → all green.
- [ ] **Step 2:** Update `~/Project/common-tech/memory/` with an ArtifactGate entry (stack, dual-dialect divergence from postgres-client convention, location) and index line in `MEMORY.md`.
- [ ] **Step 3:** Fill Phase 1 review in `~/Project/tasks/ArtifactGate/todo.md`; tick Phase 1.
