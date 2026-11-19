# ArtifactGate Phase 2 — Login & Users Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** People sign in through any OIDC provider an instance admin adds (Google, Authentik, Okta…), get admitted by invite or bootstrap rule, and manage entities, sharing, invites, linked accounts and API tokens in a web UI.

**Architecture:** OIDC via `openid-client` v6 (discovery per IdP, PKCE + state + nonce stored in a short-lived `login_attempts` row). Login results go through one admission function; sessions are DB rows keyed by sha256 of a cookie value. UI = React server components + server actions over the Phase 1 domain modules; every action re-checks access in the domain layer.

**Tech Stack:** Phase 1 stack + `openid-client@6`, `jose` (tests: stub IdP signing). No UI library; one hand-written stylesheet with light/dark tokens.

**Spec:** `~/Project/ArtifactGate/docs/specs/2026-11-16-artifactgate-design.md` (§6 Identity/IdentityProvider/Invite, §7.1, §7.7, §7.8, §8). Builds on branch `phase-2-login-users` (stacked on `phase-1-core-mcp`).

## Global Constraints

- All Phase 1 constraints (dual dialect, portable types, NotFound-not-Forbidden, domain-layer access checks).
- Login binds on `(issuer, subject)`; email-based admission requires `email_verified === true`; never auto-link by email (spec §7.1).
- Session cookie `ag_session`: HttpOnly, SameSite=Lax, Secure when `APP_URL` is https, Path=/. Stored as sha256. Absolute TTL 7 days, idle TTL 24 h.
- IdP client secrets encrypted at rest: AES-256-GCM, key = HKDF-SHA256(`APP_SECRET`, info `"artifactgate:idp-secret"`).
- `returnTo` after login must be a same-origin relative path starting with `/` and not `//` (open-redirect guard).
- State-changing UI = server actions (Next checks Origin) or POST routes; no state change on GET.
- Instance admins only: manage IdPs, create entities, deactivate users. Entity admins: entity members, entity invites. Owners/entity admins: sharing + invites on a project/loose artifact.
- External sharing: inviting/sharing to a non-member of the entity is refused when `entities.allow_external_sharing = 0`; external collaborators can't be `owner`.
- Deactivating a user revokes all their sessions (tokens already die via Phase 1 status check).
- Copy: no "Vercel"/template branding anywhere; product name "ArtifactGate".

## Review Focus

1. Callback replay / state mismatch / expired attempt (>10 min) / nonce mismatch → login refused, no session, attempt row consumed once. Test in Task 3.
2. Same verified email arriving from a second IdP while not logged in → refused with "sign in with your usual provider and link from Settings"; no user created, no identity bound. Test in Task 4.
3. `returnTo` values `//evil.com`, `https://evil.com`, `/\evil.com`, `javascript:` → replaced with `/`. Test in Task 3.
4. Invite token reuse, expired invite, invite for email A used by user with email B → refused. Test in Task 5.
5. Last owner of a project/loose artifact removed or demoted → refused (would orphan it). Test in Task 6.

---

### Task 1: Schema 0002 + secret encryption

**Files:**
- Create: `src/db/migrations/0002_auth.ts`, `src/crypto.ts`; Modify: `src/db/types.ts`, `src/db/migrate.ts`
- Test: `tests/crypto.test.ts`, extend `tests/db.test.ts`

**Interfaces:**
- Tables: `identity_providers(id, kind 'google'|'oidc', name, issuer, client_id, client_secret_enc, enabled, created_at)`; `identities(id, user_id, provider_id, issuer, subject, email, created_at; unique issuer+subject)`; `sessions(id, user_id, token_hash unique, created_at, last_seen_at, expires_at)`; `login_attempts(id, provider_id, state, nonce, code_verifier, return_to, link_user_id null, created_at)`; `invites(id, email, scope 'entity'|'project'|'artifact', target_id, role, token_hash unique, created_by, expires_at, accepted_at null, accepted_by null, created_at)`.
- `encryptSecret(appSecret: string, plain: string): string` (base64url `iv.ciphertext.tag`); `decryptSecret(appSecret, enc): string` (throws on tamper).

- [ ] **Step 1: Failing tests** — `encrypt/decrypt roundtrip`; `ciphertext differs for same input (random IV)`; `tampered ciphertext throws`; `wrong APP_SECRET throws`; db: `identities unique(issuer, subject)`; `sessions token_hash unique`.
- [ ] **Step 2–4:** Fail → implement (node:crypto only) → pass on both dialects.
- [ ] **Step 5:** Commit `feat: auth schema and secret encryption`.

### Task 2: Identity providers + sessions

**Files:**
- Create: `src/auth/idps.ts`, `src/auth/sessions.ts`
- Test: `tests/idps.test.ts`, `tests/sessions.test.ts`

**Interfaces:**
- `createIdp(ctx, actor: AnyActor, { kind, name, issuer, clientId, clientSecret }): Promise<{ id }>` (instance admin; issuer must be `https://` unless host is localhost/127.0.0.1; trailing slash stripped); `updateIdp(ctx, actor, id, patch)`; `listIdps(ctx, { enabledOnly }): Promise<IdpPublic[]>` (never returns secrets); `getIdpWithSecret(ctx, id)` (internal).
- `bootstrapIdpFromEnv(ctx)`: if `OIDC_ISSUER`+`OIDC_CLIENT_ID` set and no IdP with that issuer exists → create (name `OIDC_NAME` or issuer host; kind `google` when issuer is `https://accounts.google.com`). Config gains optional `oidc?: { issuer, clientId, clientSecret?, name? }` (secret via `_FILE` support).
- `createSession(ctx, userId): Promise<{ cookieValue, expiresAt }>`; `getSessionUser(ctx, cookieValue | undefined): Promise<SessionUser | null>` (`{ userId, email, name, isInstanceAdmin, sessionId }`; null if missing/expired/idle >24h/user inactive; bumps `last_seen_at` at most once per minute); `revokeSession(ctx, sessionId)`; `revokeUserSessions(ctx, userId)`; `sessionCookie(config, value, expiresAt): string` (Set-Cookie header value).
- Audit: `idp.created`, `idp.updated`, `session.revoked_all`.

- [ ] **Step 1: Failing tests** — `non-admin cannot create IdP (Forbidden)`; `http issuer refused unless localhost`; `listIdps never exposes secret`; `bootstrap creates once, idempotent`; `session roundtrip`; `expired → null`; `idle > 24h → null`; `deactivated user → null`; `revokeUserSessions kills all`; `cookie has HttpOnly; SameSite=Lax; Path=/ and Secure only for https APP_URL`.
- [ ] **Step 2–4:** Fail → implement → pass both dialects.
- [ ] **Step 5:** Commit `feat: identity providers and server-side sessions`.

### Task 3: OIDC login flow

**Files:**
- Create: `src/auth/oidc.ts`, `src/app/auth/login/[idp]/route.ts`, `src/app/auth/callback/route.ts`, `src/app/auth/logout/route.ts`, `tests/helpers/stub-idp.ts`
- Test: `tests/oidc.test.ts`

**Interfaces:**
- `safeReturnTo(v: string | null): string`.
- `beginLogin(ctx, { idpId, returnTo, linkUserId? }): Promise<{ redirectUrl: string; attemptCookie: string }>` — discovery (cached per issuer per process, 1 h), PKCE S256, random state + nonce, row in `login_attempts`, cookie `ag_login=<attemptId>` (HttpOnly, Lax, 10 min).
- `completeLogin(ctx, { callbackUrl: URL, attemptId }): Promise<{ idpId, claims: { iss, sub, email?, emailVerified, name? }, returnTo, linkUserId? }>` — loads + deletes attempt (single use), rejects if older than 10 min, `authorizationCodeGrant` with expected state/nonce/PKCE, id_token required. Throws `LoginError(reason)`.
- Callback route = `completeLogin` → `admitLogin` (Task 4) → `createSession` → 303 to `returnTo`; any failure → 303 `/login?error=<code>` (codes: `expired`, `denied`, `link_required`, `inactive`, `provider`).
- Logout = POST only, revokes session, clears cookie, 303 `/login`.
- `tests/helpers/stub-idp.ts`: real `node:http` server on port 0 serving discovery, JWKS (ES256 via `jose`), `/authorize` (302 back with code+state), `/token` (signs id_token with configurable claims). No module mocks.

- [ ] **Step 1: Failing tests** — `safeReturnTo` table (`/x` ok; `//evil.com`, `https://evil.com`, `/\\evil.com`, `javascript:alert(1)`, `` → `/`); `full flow against stub IdP yields claims`; `state mismatch → LoginError`; `attempt reused → LoginError`; `attempt older than 10 min → LoginError`; `nonce mismatch → LoginError`; `id_token signed by other key → LoginError`.
- [ ] **Step 2–4:** Fail → implement → pass.
- [ ] **Step 5:** Commit `feat: OIDC login with PKCE, state, nonce`.

### Task 4: Admission + account linking

**Files:**
- Create: `src/auth/admission.ts`
- Test: `tests/admission.test.ts`

**Interfaces:**
- `admitLogin(ctx, { idpId, claims, linkUserId? }): Promise<{ userId } | { refused: 'link_required' | 'inactive' | 'denied' }>`. Order (first match wins):
  1. identity `(iss, sub)` exists → its user (refuse `inactive` if deactivated; when `linkUserId` set and identity belongs to someone else → `denied`).
  2. `linkUserId` set → bind new identity to that user (audit `identity.linked`).
  3. `emailVerified` false or no email → `denied`.
  4. A user with that email exists → `link_required` (never auto-link).
  5. Pending, unexpired invite(s) for that email → `ensureUser` + bind identity + accept every matching invite (Task 5 `acceptInvitesForEmail`) → user.
  6. Email equals `BOOTSTRAP_ADMIN_EMAIL` and no instance admin exists yet → create instance admin + bind.
  7. else `denied`.
- Bind is `insert` guarded by unique(issuer, subject); a lost race → re-read and apply rule 1.
- Audit: `login.succeeded`, `login.refused` (metadata reason, issuer; email JSON-quoted).

- [ ] **Step 1: Failing tests** — one per rule; plus `second IdP with same verified email while logged out → link_required, no identity row`; `bootstrap admin only when no instance admin exists`; `unverified email with pending invite → denied`; `linking an identity owned by another user → denied`.
- [ ] **Step 2–4:** Fail → implement → pass both dialects.
- [ ] **Step 5:** Commit `feat: login admission rules and account linking`.

### Task 5: Invites

**Files:**
- Create: `src/domain/invites.ts`, `src/app/invite/[token]/page.tsx`
- Test: `tests/invites.test.ts`

**Interfaces:**
- `createInvite(ctx, actor, { email, scope, targetId, role }): Promise<{ id; url }>` — entity scope: entity admin/instance admin, role `admin|member`; project/artifact scope: owner (via `requireRole(...,'owner')`), role `viewer|commenter|editor|owner`; refuses `owner` for non-entity-members; refuses non-members when `allow_external_sharing=0`. Token `agi_` + 32 random bytes base64url, stored hashed, expires in 14 days. `url = ${appUrl}/invite/${token}`.
- `acceptInvite(ctx, userId, token)`: valid, unexpired, unaccepted, and user's email equals invite email → apply membership/share (upsert, never downgrade an existing higher role) and mark accepted.
- `acceptInvitesForEmail(ctx, trx, userId, email)`: used by admission rule 5.
- `listInvites(ctx, actor, target)`, `revokeInvite(ctx, actor, id)`.
- Invite page: logged in → accept and redirect to the target; logged out → show "Sign in to accept" with IdP buttons (`returnTo=/invite/<token>`).
- Audit: `invite.created`, `invite.accepted`, `invite.revoked`.

- [ ] **Step 1: Failing tests** — `owner invites viewer to project`; `editor cannot invite (Forbidden)`; `external invite blocked when allow_external_sharing=0`; `external owner invite refused`; `reused token refused`; `expired refused`; `email mismatch refused`; `accepting never downgrades existing editor to viewer`.
- [ ] **Step 2–4:** Fail → implement → pass both dialects.
- [ ] **Step 5:** Commit `feat: invites for entities, projects, and artifacts`.

### Task 6: Sharing, entity members, user admin

**Files:**
- Create: `src/domain/sharing.ts`; Modify: `src/domain/entities.ts`, `src/domain/users.ts`
- Test: `tests/sharing.test.ts`

**Interfaces:**
- `listShareMembers(ctx, actor, target)` (viewer+ sees list; returns `{ userId, email, name, role, external: boolean }`); `setShareMember(ctx, actor, target, userId, role)` and `removeShareMember(ctx, actor, target, userId)` — owner/entity admin; refuse leaving zero owners; external rules as Task 5. Target must be a project or a **loose** artifact (in-project artifact → InvalidInput "share the project").
- `listEntityMembers(ctx, actor, entityId)`, `removeEntityMember(...)` (entity admin; refuse removing the last admin), `updateEntitySettings(ctx, actor, entityId, { name?, allowExternalSharing? })`.
- `deactivateUser(ctx, actor, userId)` / `reactivateUser` (instance admin; calls `revokeUserSessions`); `listUsers(ctx, actor, { q? })` (instance admin).
- Audit: `share.set`, `share.removed`, `entity.member_removed`, `entity.updated`, `user.deactivated`, `user.reactivated`.

- [ ] **Step 1: Failing tests** — `owner adds editor`; `editor cannot change sharing (Forbidden)`; `removing last owner refused`; `demoting last owner refused`; `sharing in-project artifact → InvalidInput`; `last entity admin cannot be removed`; `deactivate revokes sessions and blocks token auth`.
- [ ] **Step 2–4:** Fail → implement → pass both dialects.
- [ ] **Step 5:** Commit `feat: sharing, entity members, user admin`.

### Task 7: Web UI

**Files:**
- Create: `src/app/globals.css` (replace), `src/app/layout.tsx` (replace), `src/app/page.tsx` (replace), `src/app/login/page.tsx`, `src/app/e/[entity]/page.tsx`, `src/app/e/[entity]/settings/page.tsx`, `src/app/p/[projectId]/page.tsx`, `src/app/share/[type]/[id]/page.tsx`, `src/app/settings/tokens/page.tsx`, `src/app/settings/accounts/page.tsx`, `src/app/admin/page.tsx`, `src/app/admin/idps/page.tsx`, `src/web/session.ts`, `src/web/actions.ts`, `src/web/ui.tsx`; Delete: `public/*.svg` template assets, `src/app/page.module.css`.
- Test: `tests/web-actions.test.ts`

**Interfaces:**
- `requireUser(): Promise<SessionUser>` (reads cookie via `next/headers`, redirects to `/login?returnTo=` when absent); `currentActor(user): Actor`.
- Server actions in `src/web/actions.ts` are thin: parse `FormData` → domain call with the session actor → `revalidatePath`. Exported for tests as `(ctx, user, formData)` cores with a wrapper that resolves ctx/user.
- Pages (all require login except `/login`, `/invite/*`):
  - `/` — "Your entities" (with role badge) + "Shared with me" (projects/loose artifacts from entities where user is a guest).
  - `/e/[entity]` — projects + loose artifacts the user can see; "New project".
  - `/e/[entity]/settings` — entity admin: members (role change, remove), invite member, settings (name, allow external sharing).
  - `/p/[projectId]` — artifacts in project (title, kind, updated, version count), link to `/a/<id>` (Phase 3 viewer).
  - `/share/[project|artifact]/[id]` — members list, add by email (existing user → set role; unknown email → invite link shown once), pending invites with revoke.
  - `/settings/tokens` — list (name, scope, narrowing, last used, created), create (shows token once + Claude Code / Codex / Cursor config snippets for `${APP_URL}/mcp`), revoke.
  - `/settings/accounts` — linked identities; "Link another provider" buttons (start login with `linkUserId`); "Sign out everywhere".
  - `/admin` — instance admin: users (search, deactivate/reactivate), entities (create with first admin email); `/admin/idps` — add/edit/enable IdPs (secret write-only), shows callback URL `${APP_URL}/auth/callback` to paste into the provider.
  - `/login` — enabled IdPs as buttons; error messages for each `error` code (`link_required` → "This email already has an account. Sign in with the provider you used before, then link this one under Settings → Accounts.").
- Styling: CSS variables on `:root` with `prefers-color-scheme: dark` override; system font stack; max-width 1100px layout; works at 375px width.

- [ ] **Step 1: Failing tests** for action cores — `createProjectAction creates and returns slug`; `shareAction with unknown email returns invite url`; `createTokenAction returns token once and snippets containing APP_URL/mcp`; `addIdpAction by non-admin → Forbidden`.
- [ ] **Step 2–4:** Fail → implement actions → pass.
- [ ] **Step 5:** Build pages. `pnpm build` passes; `pnpm lint` clean.
- [ ] **Step 6: Manual check** — `pnpm dev` with stub IdP (`pnpm tsx tests/helpers/stub-idp.ts --serve` exposes a dev IdP on :4000 with a fixed user) or the owner's Authentik: log in as bootstrap admin → add IdP page → create entity → create project → share by email (invite link) → open invite in private window → accept → tokens page shows snippet. Record result in todo.md.
- [ ] **Step 7:** Commit `feat: web UI for login, entities, sharing, tokens, admin`.

### Task 8: Wrap-up

- [ ] **Step 1:** `pnpm lint && pnpm typecheck && pnpm test && pnpm test:pg && pnpm build` green.
- [ ] **Step 2:** README: "Sign-in setup" (callback URL, adding Google: OAuth client in Google Cloud console, issuer `https://accounts.google.com`; adding Authentik), `.env.example` gains `OIDC_*`.
- [ ] **Step 3:** Update `CLAUDE.md` (auth layout), common-tech memory if anything non-obvious, todo.md review.
