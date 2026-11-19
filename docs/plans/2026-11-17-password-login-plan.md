# ArtifactGate — Email + Password Login Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** People can sign in with email + password (salted + peppered hash) alongside SSO, with the standard account features, while keeping ArtifactGate invite-only; a password account and an SSO login with the same verified email become one account.

**Decisions (owner, 2026-11-17):** option 2: invite-only; emails (invite, reset, verify) go out through SMTP when configured, otherwise links are copied by hand (admin reset link). TOTP 2FA: later.

**Architecture:** `src/auth/passwords.ts` (hash/verify/policy/pepper), `src/auth/password-login.ts` (login with throttle, change, set, reset tokens), `src/auth/mailer.ts` (nodemailer over SMTP, optional). Sessions reuse `createSession`. Admission's existing "pre-provisioned binds on first verified SSO login" rule is extended to password accounts whose email is verified.

**Tech:** `bcryptjs` (common-tech standard), node:crypto HMAC for the pepper, `nodemailer`.

## Global Constraints

- Hash: `bcrypt( base64( HMAC-SHA256(pepper, password) ), cost BCRYPT_ROUNDS=12 )`. base64 of the 32-byte HMAC is 44 chars, inside bcrypt's 72-byte limit, no NULs. Stored with `pepper_version`.
- Pepper: `PASSWORD_PEPPER` (≥32 bytes, `_FILE` supported) + `PASSWORD_PEPPER_VERSION` (default 1); optional `PASSWORD_PEPPER_PREVIOUS` + `PASSWORD_PEPPER_PREVIOUS_VERSION` for rotation; a login with an old-version hash re-hashes with the current pepper. Password login is **off** when no pepper is configured (the login page hides the form; admin page says why).
- Policy: 12–128 chars; not in the bundled common-password list (top 10k, lowercase compare); not containing the email's local part. Same messages everywhere.
- Login throttle (auth-hardening §1): reserve the attempt synchronously before any await; 5 failures per email or per IP → locked 15 min; success clears. Unknown email still runs bcrypt against a dummy hash (same timing). One generic error: "Email or password is incorrect."
- No enumeration: forgot-password always answers "If an account exists, we sent a link." Reset requests throttled (3 / hour / email, 10 / hour / IP).
- Tokens (reset, verify): `agr_`/`agv_` + 32 random bytes base64url, stored sha256, single-use, TTL reset 1 h, verify 24 h, previous unused tokens of the same purpose invalidated when a new one is issued.
- Password set/changed/reset → all of the user's sessions revoked (except the current one on a change made while signed in) — security.md #3.
- Deactivated users cannot sign in or reset.
- Email verified state: `users.email_verified_at`. Set by: accepting an invite (the link went to that address, or the inviter vouched), the verify link, a reset link, an SSO login with `email_verified=true`.
- Linking: SSO login whose verified email matches a user who has **no SSO identity yet** and **a verified email** binds to that user (extends admission rule 4's pre-provisioned exception). A user with an unverified email gets `link_required`. Signed-in SSO users can add a password (Account settings); signed-in password users can link SSO (existing Linked accounts page).
- Mail: `SMTP_URL` (e.g. `smtp://user:pass@host:587`) + `MAIL_FROM`; unset → no mail, links shown to the person creating them (invites, admin reset). Sending failures are logged and surfaced as "couldn't send email; copy the link instead", never lost silently.
- Everything audited: `password.login.succeeded|failed|locked`, `password.set`, `password.changed`, `password.reset.requested|completed`, `email.verified`.
- Plus (owner pain point): the app creates the SQLite file's directory and `STORAGE_PATH` on startup.

## Review Focus

1. Concurrent wrong-password burst (20 at once) → exactly 5 evaluated, then locked.
2. Unknown vs known email → same message and similar timing on login and forgot-password.
3. Attacker-controlled path to a password on someone else's email (no invite, no proven email) → impossible; SSO auto-link only to verified-email password accounts.
4. Old pepper version → login still works and the hash is upgraded; wrong/missing pepper → login fails closed with a clear operator log, never "any password works".
5. Reset token reuse/expiry/other user → refused; reset revokes all sessions.

---

### Task 1: Schema 0005 + auto-create data dirs
`password_credentials(user_id pk → users cascade, hash, pepper_version integer, updated_at)`, `auth_tokens(id, user_id → users cascade, purpose 'reset'|'verify', token_hash unique, expires_at, used_at null, created_at)`, `users.email_verified_at text null`. `createDb`/`createBlobStore` mkdir parents. Tests: schema; `createDb` on a path whose folder doesn't exist works.

### Task 2: Password hashing + policy + config
`src/auth/passwords.ts`: `hashPassword(cfg, pw)`, `verifyPassword(cfg, pw, row): { ok, needsRehash }`, `checkPasswordPolicy(pw, email): string | null`; config gains `password?: { pepper, version, previous? }`, `bcryptRounds`, `mail?: { url, from }`. Tests: roundtrip; wrong password; pepper rotation (old version verifies + needsRehash); missing pepper → hashing refuses; policy table (short, common, contains email, 129 chars).

### Task 3: Login, change, set, throttle
`src/auth/password-login.ts`: `passwordLogin(ctx, { email, password, ip }): { userId } | { refused: 'invalid' | 'locked' | 'disabled' }`, `setPassword(ctx, actor, { password })` (no existing password), `changePassword(ctx, actor, { current, next, keepSessionId })`. In-memory throttle per auth-hardening §1. Tests: success → session-ready userId; wrong → invalid; unknown email → same; 20 concurrent wrong → exactly 5 bcrypt evaluations then locked; deactivated → invalid; rehash on old pepper; change requires current; change/set revoke other sessions; audits.

### Task 4: Tokens, reset, verify, mailer
`issueToken`, `consumeToken`; `requestPasswordReset(ctx, { email, ip })` (throttled, always same result, sends mail if configured); `adminResetLink(ctx, actor, userId)` (instance admin; returns URL); `resetPassword(ctx, { token, password })` (sets password, verifies email, revokes sessions); `sendVerification` / `verifyEmail(ctx, token)`. `src/auth/mailer.ts`: `sendMail(ctx, { to, subject, text })` (nodemailer; no-op returning `false` when unconfigured). Invites: when mail is configured, `createInvite` also emails the link. Tests use a fake transport injected via ctx (real nodemailer `jsonTransport`).

### Task 5: Admission + invites with passwords
Accepting an invite while signed out can create a password account (name + password) on the invite page; marks email verified. Admission rule 4 extension (verified-email password user with no SSO identity binds). SSO login with verified email sets `email_verified_at`. Tests: invite → password account → login; SSO after password with same verified email links; unverified password account → link_required; no way to create a password account without an invite.

### Task 6: UI + routes
Login page: email/password form (when enabled) above SSO buttons, generic errors, "Forgot password?". Pages: `/forgot`, `/reset/[token]`, `/verify/[token]`. Invite page: "Create an account with a password" when signed out. Account settings: new "Password" tab (set / change; shows email-verified state, "send verification email"). Admin users: "Reset link" action (copy). Server-action tests; Chrome check on :3100.

### Task 7: Wrap-up
Full gate, README (password login, pepper backup warning, SMTP), CLAUDE.md, `.env.example`, final Opus review, fixes.
