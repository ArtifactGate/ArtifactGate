# Artifact shares inside projects — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every artifact, including one inside a project, has its own share list; artifact-only viewers never see the project.

**Architecture:** Reuse `share_members` / `invites` / `group_grants` rows with `target_type|scope = 'artifact'` for in-project artifacts. `effectiveRole` takes max(project role, artifact role). Project identity is redacted in one place (the artifact read functions) so every surface built on them follows.

**Tech Stack:** Next.js App Router, TypeScript, Kysely (SQLite + Postgres), Vitest.

**Spec:** `docs/specs/2026-11-19-artifact-shares-in-projects-design.md`

## Global Constraints
- Every query works on SQLite and Postgres; run `pnpm test` and `pnpm test:pg` before each commit touching `src/domain`.
- No schema change.
- No access → `NotFound`; too-low role → `Forbidden`.
- Access decisions only in `src/domain/access.ts`.
- Audit actions unchanged (`share.set`, `share.removed`, `invite.*`, `group_grant.*`, `artifact.moved`).

## Review Focus
- Artifact-only user opens the artifact: no project name/slug/id anywhere (viewer breadcrumb, diff page, library, search, MCP `search`). → Task 3 tests.
- Project viewer + artifact editor: role is editor on that artifact, viewer on siblings. → Task 1 test.
- Project-scoped API token whose user has only an artifact share in that project: still reaches it; a token scoped to another project does not. → Task 1 test.
- Artifact-only user clicks a relative link inside the artifact: NotFound (no sibling lookup into the hidden project). → Task 3 test.
- Removing the only artifact-level owner of an in-project artifact is allowed (project owners remain); for a loose artifact still refused. → Task 2 test.

---

### Task 1: Access = max(project role, artifact role)

**Files:**
- Modify: `src/domain/access.ts` (`locate`, `effectiveRole`)
- Modify: `src/domain/artifacts.ts:152-162` (`listArtifacts` share predicate)
- Test: `tests/access.test.ts`, `tests/artifacts.test.ts`

**Interfaces:**
- Produces: `locate` returns `{ entityId, projectId, shares: Target[] }` (artifact in project → `[project, artifact]`; else `[target]`). `effectiveRole` signature unchanged.

- [ ] **Step 1: Failing tests** in `tests/access.test.ts` (`describe('artifact shares in projects')`), seed: project p1 with `ed` viewer on project, artifact `a1` + `a2` in p1, `ed` editor on `a1`, `ext` (no entity membership) viewer on `a1` only.
  - `effectiveRole(ed, a1) === 'editor'`, `effectiveRole(ed, a2) === 'viewer'`
  - `effectiveRole(ext, a1) === 'viewer'`, `effectiveRole(ext, a2) === null`, `effectiveRole(ext, project p1) === null`
  - `effectiveRole({userId:'ext', tokenProjectId:'p1'}, a1) === 'viewer'`; with `tokenProjectId:'p2'` → `null`
  - `effectiveRole({userId:'ed', tokenScope:'read'}, a1) === 'viewer'`
  - In `tests/artifacts.test.ts`: `listArtifacts(ext, {entityId:'e1'})` ids `=== ['a1']`.
- [ ] **Step 2:** `pnpm test tests/access.test.ts tests/artifacts.test.ts` → new cases FAIL.
- [ ] **Step 3:** Implement. `effectiveRole` non-admin branch: one query on `share_members` with `(target_type,target_id) in shares`, take highest by `RANK`. `listArtifacts`: drop the `a.project_id is null` condition from the artifact-share branch.
- [ ] **Step 4:** both suites PASS.
- [ ] **Step 5:** commit `feat(access): artifact shares count inside projects`.

### Task 2: Sharing, invites, group grants on in-project artifacts

**Files:**
- Modify: `src/domain/sharing.ts` (`authorize`, last-owner checks)
- Modify: `src/domain/invites.ts:52-56` (`authorizeTarget`, also used by group grants)
- Check: `src/jobs/group-sync.ts:100-110` works for in-project artifacts (only reads `entity_id`)
- Test: `tests/sharing.test.ts`, `tests/invites.test.ts`, `tests/group-grants.test.ts`

**Interfaces:**
- Consumes: Task 1 `effectiveRole`.
- Produces: `setShareMember` / `removeShareMember` / `createInvite` / group-grant create accept in-project artifacts.

- [ ] **Step 1: Failing tests**
  - `sharing.test.ts`: replace `'sharing in-project artifact -> InvalidInput'` with `'project owner shares an in-project artifact'`: `setShareMember(own, {artifact a-in}, 'bob', 'viewer')` resolves; `effectiveRole(bob, a-in) === 'viewer'`; `listShareMembers(own, a-in)` contains bob.
  - `'project editor cannot share an in-project artifact'` → `Forbidden`.
  - `'artifact owner (not project owner) can share it'`: give `mem` owner on `a-in`, `mem` adds `bob` → resolves.
  - `'last artifact-level owner removable inside a project'`: `mem` owner on `a-in` only owner row → `removeShareMember(own, a-in, 'mem')` resolves. Loose artifact last-owner still `Conflict` (existing test covers projects; add one for loose).
  - `invites.test.ts`: `createInvite(own, {scope:'artifact', targetId:'a-in'})` resolves.
  - `group-grants.test.ts`: create grant at artifact scope on an in-project artifact resolves.
- [ ] **Step 2:** run → FAIL (`InvalidInput`).
- [ ] **Step 3:** Remove the "belongs to a project" refusal in both places. In `sharing.ts`, run the `owners(trx, target) <= 1` checks only when `target.type === 'project'` or the artifact has `project_id` null (return `projectId` from `authorize` alongside `entityId`).
- [ ] **Step 4:** both suites PASS.
- [ ] **Step 5:** commit `feat(sharing): share artifacts inside projects`.

### Task 3: Hide the project from artifact-only users

**Files:**
- Modify: `src/domain/access.ts` — add `visibleProjectId(ctx: Ctx, actor: Actor, projectId: string | null): Promise<string | null>` (= `projectId` when `effectiveRole(project) !== null`, else `null`)
- Modify: `src/domain/artifacts.ts` — `getArtifact` returns `artifact.project_id` through `visibleProjectId`; `listArtifacts` maps each row's `project_id` the same way (cache per distinct project id; `// ponytail: one check per distinct project`); with `input.projectId` set and that project not visible → return `[]`
- Modify: `src/domain/library.ts` — "shared" artifact rows: drop `a.project_id is null`; null `projectId/projectSlug/projectName` when `visibleProjectId` is null; update doc comment
- `src/content/viewer.ts`, `src/domain/links.ts`, `src/domain/browse.ts`, `src/domain/search.ts`, MCP: no change expected (they read `project_id` from the functions above) — verify via tests
- Test: `tests/viewer-data.test.ts`, `tests/library.test.ts`, `tests/search.test.ts`, `tests/links.test.ts`, `tests/browse.test.ts`

**Interfaces:**
- Consumes: Task 1/2.
- Produces: `visibleProjectId` exported from `access.ts`.

- [ ] **Step 1: Failing tests** (seed as Task 1: `ext` viewer on `a1` in p1 only)
  - viewer-data: `loadViewer(ext, a1).breadcrumb.project === undefined`; `.artifact.project_id === null`. Project member: breadcrumb.project defined.
  - library: `listLibrary(ext).shared.artifacts` has `a1` with `projectId/projectSlug/projectName` null.
  - search: `omniSearch(ext, title of a1)` artifact result has `projectSlug === null`, and no project result for p1.
  - links: `resolveArtifactLink(ext, {artifactId:'a1', href:'a2.md'})` → `NotFound`; project member same call → path of a2.
  - browse: `ext` browsing e1 sees `a1` as a top-level artifact, no p1 item.
  - artifacts: `listArtifacts(ext, {entityId:'e1', projectId:'p1'})` → `[]`.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** implement as listed under Files.
- [ ] **Step 4:** full `pnpm test` and `pnpm test:pg` PASS.
- [ ] **Step 5:** commit `feat(access): hide project from artifact-only viewers`.

### Task 4: Moves keep the artifact's own shares

**Files:**
- Modify: `src/domain/artifacts.ts` `moveArtifact` (+ its doc comment)
- Test: `tests/artifacts.test.ts` (existing move tests)

- [ ] **Step 1: Failing tests**
  - Loose → project: artifact share for `bob` and its group grant survive; `effectiveRole(bob, a) === <role>`.
  - Project → loose with artifact shares but no artifact owner row: owner row inserted for creator (or mover per existing rule); existing shares kept.
  - Project → loose when an owner row already exists: no duplicate insert error.
  - Update existing tests that asserted shares/grants are dropped.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** Remove the `share_members` / `group_grants` deletes. On move to loose, insert the owner row with `onConflict(...).doUpdateSet({ role: 'owner' })` only if no `owner` row exists.
- [ ] **Step 4:** both suites PASS.
- [ ] **Step 5:** commit `feat(artifacts): keep artifact shares across moves`.

### Task 5: UI, docs, tracking

**Files:**
- Modify: `src/app/e/[entity]/a/[artifact]/page.tsx:87` — Share button when `isOwner` (drop `!artifact.project_id`)
- Modify: `src/web/share-page.tsx` — for an artifact whose (visible) `project_id` is set, a line under the header: "Members of **{project name}** also have access." linking to `${projectPath(...)}/share` (only when the viewer can see the project — use the redacted `project_id`)
- Modify: `docs/user/using.md` Sharing section: artifacts inside a project can be shared on their own; access is the higher of the two; people with only an artifact share don't see the project
- Modify: `CLAUDE.md` — Built-in docs line ("access inside a project comes from the project's shares" → "…the project's shares plus per-artifact shares"), Google groups line (moving no longer deletes grants)
- Modify: `docs/roadmap.md` (done entry), `docs/backlog.md` (add + tick)
- Test: `tests/docs.test.ts` (links stay valid)

- [ ] **Step 1:** implement UI + docs.
- [ ] **Step 2:** `pnpm typecheck && pnpm lint && pnpm test` PASS.
- [ ] **Step 3:** manual: `pnpm dev`, as project owner open an in-project artifact → Share visible → add a second user as viewer; sign in as that user → artifact opens, breadcrumb shows entity only, Library → Shared with me lists it.
- [ ] **Step 4:** commit `feat(web): share button on every artifact`.
