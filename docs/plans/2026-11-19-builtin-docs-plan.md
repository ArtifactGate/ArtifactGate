# Built-in docs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (owner's choice: native) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Split `docs/` into user/admin guides, seed them on startup as two projects in a built-in "ArtifactGate" entity, keep them current, and serve `ag.mjs` + `SKILL.md` downloads.

**Architecture:** A startup job (`src/jobs/builtin-docs.ts`) creates a system user, entity, two projects and two multi-file Markdown artifacts through the existing domain functions, recording each object in a new `instance_settings` table so it resumes and never recreates deleted items. `ensureUser` gives every new user a viewer share on "How to use".

**Tech Stack:** Next.js route handlers, Kysely (Postgres + SQLite), Vitest.

**Spec:** `docs/specs/2026-11-19-builtin-docs-design.md`

## Global Constraints
- Every query works on both dialects; DB change → run `pnpm test` AND `pnpm test:pg` (docker compose -f docker-compose.dev.yml up -d).
- Admin guide content never reachable by non-instance-admins.
- Never recreate a deleted guide/project/entity; updates are new versions.
- System user: email `docs@artifactgate.invalid`, name `ArtifactGate`, no identity/password, not instance admin.
- Entity slug `artifactgate` (fallback `artifactgate-docs`, then `artifactgate-docs-2`, …), name `ArtifactGate`. Projects: "How to use" (`how-to-use`), "Admin guide" (`admin-guide`). Artifacts: "User guide", "Admin guide". Share source `builtin`.
- Download links in `docs/user/*.md` are written `../../cli/ag.mjs` and `../../skills/artifactgate/SKILL.md`; seeding rewrites them to `${APP_URL}/downloads/ag.mjs` / `${APP_URL}/downloads/SKILL.md`.

## Review Focus
- Fresh install with zero users → seed works (system user only), first real user created later gets the User guide share.
- Admin deletes the "How to use" project → restart doesn't recreate it; new users get no share and `ensureUser` doesn't throw.
- An ordinary user lists entities/projects/search → never sees the Admin guide (content search included).
- Crash between steps (simulate by pre-writing some keys) → rerun completes without a second entity.
- `APP_URL` changes → one new version per guide, not one per start.

---

### Task 1: Split the repo docs

**Files:** move `docs/{using-artifactgate,agents,cli}.md` → `docs/user/{using,agents,cli}.md` + new `docs/user/index.md`; move `docs/{getting-started→install,configuration,sign-in,google-groups,deployment,admin-cli}.md` → `docs/admin/…` + new `docs/admin/index.md`; update `docs/README.md`, `README.md`, `CLAUDE.md` paths, `skills/artifactgate/SKILL.md` if it links. Test: `tests/docs.test.ts`.

- [ ] Step 1: `tests/docs.test.ts`: for every `.md` under `docs/user` and `docs/admin`, every relative markdown link (outside code fences) resolves to an existing file **inside the same guide folder** (anchors checked against headings, GitHub slug rules), except in `docs/user` the two allowed download links. Plus: both folders have `index.md`. Run → FAIL (folders missing).
- [ ] Step 2: move/split files with `git mv`; add an "If you're an entity admin" section to `using.md` (members, tags, activity log); admin pages reference the User guide by name only. `agents.md` CLI/skill install points at the download links.
- [ ] Step 3: test passes; repo-wide link check (README + docs/*.md + docs/*/*.md) ok. Commit `docs: split guides into docs/user and docs/admin`.

### Task 2: instance settings + seeding job + new-user share

**Files:** Create `src/db/migrations/0009_instance_settings.ts`, `src/domain/instance-settings.ts`, `src/jobs/builtin-docs.ts`, `tests/builtin-docs.test.ts`. Modify `src/db/migrate.ts`, DB types file, `src/domain/users.ts` (ensureUser), `src/instrumentation.ts`, `scripts/admin.mts` (+ `seed-docs`), `tests/admin-cli.test.ts` if it pins the usage.

**Interfaces:**
- `getSetting(db: Kysely<DB> | Transaction<DB>, key: string): Promise<string | undefined>`; `setSetting(db, key, value): Promise<void>` (insert, on conflict update).
- `readGuide(docsRoot: string, guide: 'user' | 'admin', appUrl: string): Promise<FileInput[] | null>` — null when the folder is missing.
- `seedBuiltinDocs(ctx: Ctx, opts?: { docsRoot?: string }): Promise<{ seeded: boolean; updated: ('user' | 'admin')[] }>` — `docsRoot` defaults to `path.join(process.cwd(), 'docs')`.
- `shareUserGuide(trx: Transaction<DB>, userId: string): Promise<void>` — no-op unless `docs.seeded` is set and the project still exists.

- [ ] Step 1: tests (temp docs root with `user/index.md` linking `cli.md` and `../../cli/ag.mjs`, `admin/index.md`):
  - fresh DB, no users → `seeded: true`; entity `artifactgate` exists; two projects; `get` the User guide as system user: files `index.md`, `cli.md`; `index.md` contains `http://localhost:3000/downloads/ag.mjs`.
  - existing user `u` before seeding → can `getArtifact` User guide, `getArtifact` Admin guide → NotFound; `listProjects` for the entity shows only "How to use"; `omniSearch` for a word only in the admin guide → no hit.
  - user created after seeding (via `ensureUser`) → can read User guide; instance admin → can read both.
  - second run, no change → `updated: []`; change a file → `updated: ['user']`, version 2; change `appUrl` in ctx → both updated once, third run → `[]`.
  - project "How to use" soft-deleted/removed → rerun creates nothing; new `ensureUser` succeeds without share.
  - pre-existing entity with slug `artifactgate` (created by someone) → seed uses `artifactgate-docs`.
  - resume: run steps up to the entity (pre-set `docs.system_user` + `docs.entity` keys from a partial run) → rerun → exactly one docs entity.
  - missing docs root → `seeded: false`, no `docs.*` keys.
  Run → FAIL.
- [ ] Step 2: migration `0009_instance_settings` (`key text pk`, `value text not null`), register in `migrate.ts` + DB types.
- [ ] Step 3: implement settings helpers, `readGuide` (recursive `.md` only, posix paths, rewrite the two links), `seedBuiltinDocs` (resumable steps per spec; system user via `ensureUser(SYSTEM)` then `addEntityMember(SYSTEM, …, 'admin')`; publish/update as `{ userId: systemUserId }`; change check = sorted path→sha256 vs current version files; message "Docs updated"), `shareUserGuide` called inside `ensureUser`'s create transaction for the new user.
- [ ] Step 4: `instrumentation.ts`: run `seedBuiltinDocs` once at startup, log result, never crash startup. `pnpm admin seed-docs` prints the result.
- [ ] Step 5: tests pass on SQLite and Postgres. Commit `feat: seed built-in User and Admin guides on startup`.

### Task 3: downloads + external links open in a new tab

**Files:** Create `src/app/downloads/[file]/route.ts`, `tests/downloads.test.ts`. Modify `src/content/markdown.ts`, `tests/markdown.test.ts`.

**Interfaces:** `downloadFile(name: string): Promise<{ bytes: Uint8Array; filename: string } | null>` in `src/content/downloads.ts` (allowlist `ag.mjs`, `SKILL.md`); route uses `optionalUser()` → signed out: 307 to `/login?returnTo=/downloads/<file>`; unknown → 404.

- [ ] Step 1: tests: `downloadFile('ag.mjs')` bytes equal `cli/ag.mjs`; `downloadFile('../package.json')` and `downloadFile('x')` → null. Markdown: `[a](https://x.example/y)` → `target="_blank" rel="noopener noreferrer"`; `[b](cli.md)` unchanged. Route signed-out behaviour tested if `optionalUser` can be driven in tests; otherwise checked live. Run → FAIL.
- [ ] Step 2: implement; headers `content-disposition: attachment; filename="<name>"`, `content-type` (`text/javascript` / `text/markdown`), `nosniff`, `cache-control: private, max-age=300`.
- [ ] Step 3: tests pass; commit `feat: download ag CLI and agent skill from the app`.

### Task 4: docs, live check, housekeeping
- [ ] `docs/admin/deployment.md`: built-in "ArtifactGate" entity (what it is, repo version wins on restart, deleting a project stops it, image must ship `docs/ cli/ skills/` + mermaid). CLAUDE.md rules. Memory + roadmap.
- [ ] Live: fresh throwaway DB + `pnpm dev`, stub IdP sign-in as a new user → Library shows "How to use" → open User guide, click page link + download link; as instance admin see both projects.
- [ ] `pnpm test`, `pnpm test:pg`, typecheck, lint, build. Commit.
