# ArtifactGate — Phase 5: Google Group Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Entity admins and project/artifact owners grant access to a Google group; members who sign in with Google get that access, and it follows the group: added on login and every 15 minutes, removed when they leave the group, never removed because an API call failed. Instance admins can link a Workspace domain to an entity, so people from that domain join it when they sign in with Google.

**Architecture:** `src/google/directory.ts` is a small Admin SDK Directory API client (service-account JWT via `jose` + `fetch`; no `googleapis`). Grants live in `group_grants`; the last successful resolution of each grant is cached in `group_grant_members(grant_id, email)`. One function, `reconcileTarget`, turns grants + cached members into `entity_members` / `share_members` rows with `source = 'group:<grantId>'` and only ever touches group-sourced rows. The sync job (`src/jobs/group-sync.ts`) and the Google-login hook both write the cache and then call `reconcileTarget`.

**Tech Stack:** Next.js 16, Kysely (Postgres + SQLite), `jose` (already installed, moves from devDependencies to dependencies), `fetch`, Vitest.

**Spec:** `~/Project/tasks/ArtifactGate/2026-11-16-artifactgate-design.md` §6 (GroupGrant, Entity.linked_domains, member `source`), §7.1 (Google admission), §7.2 (group sync).

## Global Constraints

- Directory API only (`admin.googleapis.com/admin/directory/v1`), scope `https://www.googleapis.com/auth/admin.directory.group.readonly`, service account with domain-wide delegation impersonating `GOOGLE_ADMIN_SUBJECT`. Never the Cloud Identity transitive APIs: they're paid.
- Config (env; `_FILE` works for secrets): `GOOGLE_SERVICE_ACCOUNT_JSON` (needs `client_email` + `private_key`), `GOOGLE_ADMIN_SUBJECT`, `GROUP_SYNC_INTERVAL` (minutes, default 15). Set both of the first two, or neither. Neither → group features are hidden and admission ignores groups.
- Group access only for users with a Google identity: an `identities` row with `issuer = 'https://accounts.google.com'`, matched on that identity's email (lowercased). Password and other-OIDC accounts never get group access, even with the same email.
- Linked domain admission needs a verified Google login whose `hd` claim equals the domain **and** whose email ends in `@<domain>`. Consumer Google accounts (no `hd`) never qualify.
- Nested groups: the sync expands them itself, cycle-safe, max depth 10. `hasMember` at login covers nesting on Google's side.
- Never mass-revoke on error: a failed grant resolution keeps `group_grant_members` as it was, increments `failures`, stores `last_error`, audits `group_sync.failed`. Removal happens only after a successful full resolution.
- Group rows never override direct/invite rows: `reconcileTarget` reads and writes only rows whose `source` starts with `group:`. A user covered by several grants on one target gets the highest role; the row's source names one of those grants.
- Roles (owner decision 2026-11-18): a new grant always gives the lowest role — entity `member`, project/artifact `viewer`. Whoever manages the grant (entity admin / target owner) can raise it afterwards with `setGroupGrantRole`: entity up to `admin`, project/artifact up to `editor` (never `owner` by group).
- Config lives in env (owner OK'd, overriding the spec's per-IdP admin-UI setting). Linking domains: instance admins only (owner OK'd). Project/artifact grants respect the entity's `allow_external_sharing` per user (reuse `assertGrantAllowed`).
- Losing a group-sourced entity membership downgrades that user's owner shares in the entity to editor, the same as `removeEntityMember` (extract the shared helper, don't copy it).
- In-process timer, single replica (`ponytail:` comment); also `pnpm admin group-sync`.
- Outbound calls: hard-coded Google hosts only; response bodies read with a byte cap (5 MB); transient errors (network, 429, 5xx) retried 3× with 1 s × 2^n backoff (`retry-backoff.md` §1); 4xx thrown at once.
- Audit actions: `group_grant.created`, `group_grant.role_changed`, `group_grant.deleted`, `group_sync.applied` (metadata `{ added, removed, changed }`), `group_sync.failed`, `entity.domain_linked`, `entity.domain_unlinked`, with labels, in a "Groups & domains" audit group.

## Review Focus

1. Directory API fails mid-sync (403 bad delegation, 5xx, timeout, error on page 2 of a member list) → no membership removed; grant shows the error. *(Task 4 test: "page-2 failure keeps last-known members")*
2. A password or non-Google OIDC account with the same email as a group member → no group access, at login or in sync. *(Task 4 test: "non-Google identity never materialized"; Task 5 test)*
3. Google consumer account whose email is `x@linked-domain.com` but has no `hd` claim → not admitted, not joined. *(Task 5 test)*
4. User in two grants on one target; one grant deleted or the user leaves one group → keeps access at the remaining grant's role. *(Task 4 test)*
5. A user with a direct role who is also in a granted group; the group grant is deleted → the direct role stays exactly as it was. *(Task 4 test)*

---

### Task 1: Schema 0007 + config

**Files:**
- Create: `src/db/migrations/0007_groups.ts`
- Modify: `src/db/migrate.ts`, `src/db/types.ts`, `src/config.ts`, `tests/helpers/seed.ts` (no change to defaults unless needed), `package.json` (`jose` → dependencies)
- Test: `tests/db.test.ts`, `tests/config.test.ts`

**Interfaces:**
- Produces tables:
  - `group_grants(id text pk, scope text, target_id text, entity_id text → entities cascade, group_email text, role text, created_by text → users, created_at text, last_synced_at text null, last_error text null, failures integer not null default 0)`, unique `(scope, target_id, group_email)`.
  - `group_grant_members(grant_id text → group_grants cascade, email text, pk(grant_id, email))`.
  - `entity_domains(entity_id text → entities cascade, domain text, created_by text → users, created_at text, pk(entity_id, domain))`.
- Produces `Config['google']?: { clientEmail: string; privateKey: string; adminSubject: string }` and `Config['groupSyncIntervalMin']: number` (default 15).

- [ ] **Step 1:** Tests: `group_grants` unique `(scope,target_id,group_email)`; deleting a grant cascades `group_grant_members`; deleting an entity cascades grants and domains. Config: absent by default; parses SA JSON (+ `_FILE`); errors `GOOGLE_SERVICE_ACCOUNT_JSON: not valid JSON`, `GOOGLE_SERVICE_ACCOUNT_JSON: needs client_email and private_key`, `GOOGLE_SERVICE_ACCOUNT_JSON and GOOGLE_ADMIN_SUBJECT: set both or neither`; `GROUP_SYNC_INTERVAL` positive int.
- [ ] **Step 2:** Run `pnpm test tests/db.test.ts tests/config.test.ts` → FAIL.
- [ ] **Step 3:** Migration, types, config. Portable types only.
- [ ] **Step 4:** Run both test files on SQLite and `pnpm test:pg` → PASS.
- [ ] **Step 5:** Commit `feat: group grant, member cache and linked domain schema; Google config`.

### Task 2: Directory client

**Files:**
- Create: `src/google/directory.ts`, `tests/helpers/fake-directory.ts`
- Test: `tests/directory.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type DirectoryMember = { email: string; type: 'USER' | 'GROUP' | 'CUSTOMER'; status?: string };
  export interface Directory {
    groupExists(group: string): Promise<boolean>;
    hasMember(group: string, email: string): Promise<boolean>;
    listMembers(group: string): Promise<DirectoryMember[]>; // all pages
  }
  export class DirectoryError extends Error { status?: number }
  export function createDirectory(cfg: NonNullable<Config['google']>, fetchImpl?: typeof fetch): Directory;
  export function getDirectory(ctx: Ctx): Directory | null; // ctx.directory ?? from config (cached) ?? null
  export async function expandGroup(dir: Directory, group: string): Promise<Set<string>>; // lowercase USER emails, status ACTIVE or absent
  ```
- `Ctx` gains `directory?: Directory` (tests inject `fakeDirectory`).
- `fakeDirectory(groups: Record<string, DirectoryMember[]>, opts?: { failOn?: (group: string, page: number) => boolean })` in the test helper: an in-memory `Directory`.

- [ ] **Step 1:** Tests with a routed fake `fetch`:
  - token request is a JWT bearer grant signed RS256 by the SA key (verify with the public key via `jose`), `sub` = admin subject, `scope` as in Global Constraints; the token is cached until 5 min before `expires_in`.
  - `listMembers` follows `nextPageToken` across 2 pages; `hasMember` returns `isMember`; `groupExists` false on 404.
  - 503 then 200 → succeeds after a retry; 403 → `DirectoryError` with status 403, no retry; body over 5 MB → `DirectoryError`.
  - `expandGroup` (with `fakeDirectory`): nested A→B→C users all returned, lowercased; cycle A→B→A terminates; depth 11 → `DirectoryError('group nesting deeper than 10')`; SUSPENDED users excluded; CUSTOMER members ignored.
- [ ] **Step 2:** `pnpm test tests/directory.test.ts` → FAIL.
- [ ] **Step 3:** Implement. Endpoints: `POST https://oauth2.googleapis.com/token`; `GET /groups/{group}`; `GET /groups/{group}/hasMember/{email}`; `GET /groups/{group}/members?maxResults=200&pageToken=`. Path segments via `encodeURIComponent`. `withRetry` local to the file.
- [ ] **Step 4:** Tests PASS; `pnpm typecheck`.
- [ ] **Step 5:** Commit `feat: Directory API client with nested group expansion`.

### Task 3: Grants and linked domains (domain functions)

**Files:**
- Create: `src/domain/group-grants.ts`, `src/domain/entity-domains.ts`
- Modify: `src/domain/invites.ts` (export `authorize` as `authorizeTarget`), `src/domain/entities.ts` (extract `downgradeOwnerShares(ctx, trx, actor, entityId, userId)` from `removeEntityMember`)
- Test: `tests/group-grants.test.ts`

**Interfaces:**
- Consumes: `getDirectory`, `Directory.groupExists` (Task 2); `reconcileTarget`, `syncGrant` (Task 4 — this task calls them, so implement Task 4's signatures as no-op stubs here if executing in order, or execute Task 4 first; see Pre-flight).
- Produces:
  ```ts
  type GrantScope = 'entity' | 'project' | 'artifact';
  createGroupGrant(ctx, actor: Actor, input: { scope: GrantScope; targetId: string; groupEmail: string }): Promise<{ id: string }> // role = lowest for scope
  setGroupGrantRole(ctx, actor: Actor, id: string, role: string): Promise<void>
  listGroupGrants(ctx, actor, target: { scope: GrantScope; id: string }): Promise<{ id; groupEmail; role; lastSyncedAt; lastError; memberCount }[]>
  deleteGroupGrant(ctx, actor, id: string): Promise<void>
  linkDomain(ctx, actor, entityId: string, domain: string): Promise<void>   // instance admins only
  unlinkDomain(ctx, actor, entityId: string, domain: string): Promise<void> // instance admins only
  listDomains(ctx, actor, entityId: string): Promise<string[]>             // entity admins + instance admins
  downgradeOwnerShares(ctx, trx, actor: AnyActor, entityId, userId): Promise<void>
  ```

- [ ] **Step 1:** Tests:
  - create: entity admin on entity scope, owner on project/artifact scope; non-owner → NotFound/Forbidden as invites do; API token → Forbidden; directory not configured → `InvalidInput('Google group sync is not configured')`; unknown group → `InvalidInput('No Google group with that address')`; new grant role is `member` (entity) / `viewer` (project, artifact); `setGroupGrantRole` raises it (audited `group_grant.role_changed`, then reconciles) and rejects `owner` and roles of the other scope; duplicate → Conflict; group email lowercased; audited `group_grant.created`; triggers a sync of the new grant.
  - delete: removes the grant and its group-sourced rows (via reconcile); audited.
  - linkDomain: entity admin who isn't instance admin → Forbidden; `gmail.com` / `googlemail.com` → InvalidInput; normalizes `@YourCo.com ` → `yourco.com`; audited. unlinkDomain removes `source = 'domain'` members of that entity whose email is at that domain (with `downgradeOwnerShares`), leaves direct members.
  - `removeEntityMember` tests still pass after the helper extraction.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `pnpm test tests/group-grants.test.ts tests/sharing.test.ts tests/invites.test.ts` PASS.
- [ ] **Step 5:** Commit `feat: group grants and linked domains`.

### Task 4: Reconcile + sync job

**Files:**
- Create: `src/jobs/group-sync.ts`
- Modify: `src/instrumentation.ts` (schedule every `groupSyncIntervalMin` when `config.google` is set; first run 1 min after boot), `scripts/admin.mts` (`group-sync` command)
- Test: `tests/group-sync.test.ts`

**Interfaces:**
- Produces:
  ```ts
  reconcileTarget(ctx, trx: Transaction<DB>, target: { scope: GrantScope; targetId: string }): Promise<{ added: number; removed: number; changed: number }>
  syncGrant(ctx, grantId: string): Promise<{ ok: true } | { ok: false; error: string }>
  runGroupSync(ctx): Promise<{ grants: number; failed: number }>
  ```
- `reconcileTarget` algorithm (the one non-obvious piece):
  1. Grants on the target → for each, cached emails → active users joined through a Google identity (`identities.issuer = 'https://accounts.google.com'` and lower(`identities.email`) = email).
  2. Desired `userId → { role: highest across grants, grantId }`. Project/artifact: drop users `assertGrantAllowed` refuses (non-members when external sharing is off).
  3. Existing rows: skip users who have a non-`group:` row (direct/invite/domain). Insert missing; update role/source where different; delete `group:` rows no longer desired. Entity scope deletes call `downgradeOwnerShares`. Never remove the last entity admin: skip that delete and log.
  4. Audit `group_sync.applied` once per call when anything changed.
- `syncGrant`: `expandGroup` outside any transaction; on success, one transaction replaces the cache, sets `last_synced_at`, `failures = 0`, `last_error = null`, runs `reconcileTarget`. On failure: `failures + 1`, `last_error` (message, ≤ 500 chars), audit `group_sync.failed`, log; nothing else changes.

- [ ] **Step 1:** Tests (use `fakeDirectory`, seed users + Google identities):
  - group member with Google identity → share row `source 'group:<id>'` at the grant role; leaves group → row deleted on next sync.
  - "non-Google identity never materialized": same email via password-only user and via other-issuer identity → no row.
  - "page-2 failure keeps last-known members": first sync OK, second sync fails → rows and cache unchanged, `failures = 1`, `last_error` set, `group_sync.failed` audited.
  - two grants (viewer, editor) on one project → editor; editor grant deleted → viewer.
  - user with direct `commenter` and in the group (editor) → stays direct commenter; grant deleted → still direct commenter.
  - entity grant removal → membership gone and their project owner share is editor.
  - external sharing off → project grant skips non-members.
  - deactivated user → no row.
  - `runGroupSync` continues past a failing grant and reports `{ grants: 2, failed: 1 }`.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Implement + schedule + CLI command.
- [ ] **Step 4:** `pnpm test tests/group-sync.test.ts` and `pnpm test:pg tests/group-sync.test.ts` PASS.
- [ ] **Step 5:** Commit `feat: group sync job reconciles memberships, never revokes on error`.

### Task 5: Google login: admission and refresh

**Files:**
- Modify: `src/auth/oidc.ts` (`LoginClaims.hd?: string`), `src/auth/admission.ts`, `src/app/auth/callback/route.ts` (call refresh after a successful admit)
- Create: `src/auth/google-access.ts`
- Test: `tests/admission.test.ts`, `tests/google-access.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // Directory calls happen here, never inside a DB transaction.
  checkGoogleAccess(ctx, claims: LoginClaims): Promise<{ grants: { grantId: string; member: boolean }[]; domainEntityIds: string[] }>
  // Writes cache rows for this email (member → insert, !member → delete; failed checks → untouched), joins domain entities (source 'domain', role member), refreshes identities.email, reconciles affected targets.
  applyGoogleAccess(ctx, userId: string, email: string, access: Awaited<ReturnType<typeof checkGoogleAccess>>): Promise<void>
  ```
- `admitLogin` takes optional `google?: Awaited<ReturnType<typeof checkGoogleAccess>>`; new rule **5b** (after invites, before bootstrap): Google issuer + verified email + (any `member: true` or any domain entity) → create user + bind (rule 5b). Existing users keep rules 1–4 unchanged.
- Callback order: `completeLogin` → if Google issuer and verified email: `checkGoogleAccess` (errors → logged, treated as no matches) → `admitLogin` → on success `applyGoogleAccess` → session.

- [ ] **Step 1:** Tests:
  - new user in a granted group → admitted (rule 5b) with the group role after `applyGoogleAccess`.
  - not in any group, no domain → denied.
  - "consumer account" (`hd` missing, email at a linked domain) → denied, not joined.
  - `hd` matches a linked domain → user created and entity member `source 'domain'`.
  - non-Google issuer with an email in a group → `checkGoogleAccess` not called; denied.
  - existing Google user who left the group → `applyGoogleAccess` deletes their cache row → group row removed.
  - `hasMember` throws for one grant → that grant's cache untouched, others applied; login still succeeds.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `pnpm test tests/admission.test.ts tests/google-access.test.ts` PASS (both dialects).
- [ ] **Step 5:** Commit `feat: Google sign-in admits group members and linked-domain users`.

### Task 6: UI

**Files:**
- Create: `src/web/group-grants.tsx` (server component: grant list + add form, used on entity settings and share pages)
- Modify: `src/web/actions.ts` (cores + forms: `createGroupGrantAction`, `setGroupGrantRoleAction`, `deleteGroupGrantAction`, `linkDomainAction`, `unlinkDomainAction`), `src/app/e/[entity]/settings/page.tsx` (sections "Google groups", "Linked domains"), `src/web/share-page.tsx` (section "Google groups"), member/people rows show a "via group" / "via domain" badge from `source`, `src/app/admin/idps/page.tsx` (group sync status: configured or not, service account email, admin subject, interval), `src/domain/audit-log.ts` (labels + group)
- Test: `tests/web-actions.test.ts`, `tests/audit-log.test.ts`

- [ ] **Step 1:** Tests: action cores call the domain with the session actor; new audit actions have labels and sit in the new group.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Implement. Sections render only when `config.google` is set (domains section: editable by instance admins, read-only list for entity admins). Add form = group email only. Grant rows show group email, a role select (submit to change),  "Synced <date>" or the error in destructive text, member count, Remove (confirm dialog).
- [ ] **Step 4:** Tests PASS; `pnpm typecheck && pnpm lint && pnpm build`; Chrome check on :3100 with the fake directory wired in via an env-only dev switch is **not** added — check rendering with `config.google` unset (sections hidden) and set with a dummy key (sections visible, add grant shows "No Google group…" since the real API rejects the dummy key).
- [ ] **Step 5:** Commit `feat: manage Google group grants and linked domains in the UI`.

### Task 7: Wrap-up

- [ ] README: "Google Workspace groups" setup (enable Admin SDK API, create service account + JSON key, domain-wide delegation with the scope, pick an admin to impersonate, env vars, limitations: external members only as direct members, sync interval, single replica); linked domains need `hd`.
- [ ] CLAUDE.md "Groups" section; `.env.example`; roadmap `todo.md`; common-tech memory overview line.
- [ ] Full gate: `pnpm test`, `pnpm test:pg`, `pnpm typecheck`, `pnpm lint`, `pnpm build`.
- [ ] Final whole-branch review (fresh Opus), fix Critical/Important.
- [ ] Commit `docs: Google group sync setup`.

## Pre-flight note

Task 3's `createGroupGrant`/`deleteGroupGrant` call Task 4's `syncGrant`/`reconcileTarget`. Execute Task 4 before Task 3's create/delete tests, or land Task 4 first and then Task 3 (order 1, 2, 4, 3, 5, 6, 7); `downgradeOwnerShares` (Task 3) is needed by Task 4, so extract it at the start of Task 4 if running that order.
