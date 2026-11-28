# Sign-in

Sign-in is OIDC (SSO), email + password, or both. There is no open sign-up: people get in through an invite, an admin, a Google group or a linked domain.

## First admin

- Set `BOOTSTRAP_ADMIN_EMAIL`: the first sign-in with that (verified) email becomes instance admin, **or**
- run `pnpm admin create-admin --email you@example.com` before the first sign-in.

A user created by the CLI (instance admin, or entity admin via `create-entity --admin-email`) has no login yet, so their first sign-in with a verified matching email binds that login to the account. Once an account has a login, another provider with the same email must be linked while signed in (**Account settings → Linked accounts**).

## OIDC providers

The callback URL to register with any provider is `${APP_URL}/auth/callback` (e.g. `http://localhost:3000/auth/callback`).

Add providers in the web UI under **Admin → Sign-in providers**, or seed one at startup with `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` (or `OIDC_CLIENT_SECRET_FILE`) and optionally `OIDC_NAME`.

**Google.** Google Cloud console → APIs & Services → Credentials → create an OAuth client of type "Web application". Add the callback URL as an authorized redirect URI. Issuer: `https://accounts.google.com`.

**Authentik.** Create an OAuth2/OpenID provider and an application using it; set the redirect URI to the callback URL. Use the provider's "OpenID Configuration Issuer" as the issuer (it ends with `/`).

**One provider per issuer.** Adding a second provider with the same issuer (with or without a trailing `/`) is refused. To change a provider's client id or secret, edit it. **Remove the secret** turns it into a public client (PKCE only), for providers that issue one.

**Signing keys** are fetched once per provider and reused across sign-ins; a new key id (rotation) is fetched automatically. If a provider pulls a compromised key, save the provider in **Admin → Sign-in providers** (any edit, or Disable/Enable): that drops the stored keys at once.

**Signing in again** (as the same or another person) ends the browser's previous session. Sign-out only works from the app's own address (`APP_URL`).

**Invites** always show a copy-able link. With mail configured they are also emailed.

## Email + password

Off until you set `PASSWORD_PEPPER` (32+ random bytes, e.g. `openssl rand -hex 32`). Then:

- Accounts are still invite-only: an invite link opened while signed out offers "Create an account" (name + password). That does **not** prove the email (whoever sent the invite also has the link). With mail configured a confirmation link is sent; until it's used, no SSO login joins that account and "add by email" sends an invite instead.
- Passwords: 12–128 characters, not a common password, not containing the email's name. Stored as `bcrypt(HMAC-SHA256(pepper, password))`, cost `BCRYPT_ROUNDS` (default 12).
- 5 wrong passwords per email (and per client IP, if `CLIENT_IP_HEADER` is set) lock sign-in for 15 minutes.
- **Account settings → Password:** set a password (SSO users, within 10 minutes of signing in), change it, confirm the email. Setting, changing or resetting signs out the other browsers.
- An SSO login whose verified email matches a password account with no SSO link yet joins that account, but only if the account's email is confirmed.
- **Forgot password** emails a 1-hour link (needs mail); using it also confirms the email. Without mail, an instance admin makes a reset link on the user's admin page and sends it by hand (that one doesn't confirm the email). Either way, a reset signs the user out everywhere and revokes their API tokens (agents sign in again).
- **Offboarding:** deactivate the user in ArtifactGate too. Removing them at your IdP stops SSO, not a password they set. You can't deactivate yourself, or the last active instance admin.

> **Back up the pepper.** Without it no password can be checked: every password sign-in fails (SSO keeps working). Lost pepper = everyone resets.

Changing `PASSWORD_PEPPER` without raising `PASSWORD_PEPPER_VERSION` is detected (a fingerprint per version is stored): password sign-in is refused and the log says why.

### Two-factor (TOTP)

Users with a password can turn on two-factor sign-in under **Account settings → Password**: scan a QR code with any authenticator app, confirm with their current password and a code, and keep the 10 recovery codes they get once. Password sign-in then asks for a 6-digit code (or a recovery code) before a session exists: 5 tries per sign-in, 10 wrong codes in a row (across sign-ins and settings) lock codes for 15 minutes, codes work once, 5 minutes to enter one; the password throttle keeps counting until the code passes. Setting up, new recovery codes and turning it off need the current password; turning it on or off signs out the user's other browsers and, with mail configured, emails them. SSO sign-ins are unaffected (use your provider's own MFA), but a provider is no longer linked automatically to an account with two-factor on: link it from **Account settings** while signed in. A user who lost both phone and recovery codes: **Admin → Users → <user> → Remove two-factor** (audited, signs them out, emails them); they sign in with the password alone and can set it up again. The seeds are encrypted with a key derived from `APP_SECRET`: changing `APP_SECRET` breaks every two-factor setup (like stored provider secrets).

### Rotating the pepper

1. Move the current values to `PASSWORD_PEPPER_PREVIOUS` + `PASSWORD_PEPPER_PREVIOUS_VERSION`.
2. Set a new `PASSWORD_PEPPER` and a higher `PASSWORD_PEPPER_VERSION`, restart.
3. Each user is re-hashed with the new pepper at their next sign-in.
4. Drop the previous pepper once old hashes are gone (`select count(*) from password_credentials where pepper_version = <old>`); anyone still on it then needs a reset link.

## Mail

`SMTP_URL=smtp://user:pass@host:587` (or `smtps://…:465`) and `MAIL_FROM="ArtifactGate <noreply@example.com>"`. A failed send is logged and the UI shows the link to copy instead.

## Client IP

Set `CLIENT_IP_HEADER` to the header your reverse proxy sets (`cf-connecting-ip` behind Cloudflare, `x-forwarded-for` behind nginx/Traefik — the last entry is used). Unset = no per-IP limits. Never point it at a header clients can send straight to the app.

## API tokens

Agents use API tokens (`ag_…`) that act as a user. Three ways to get one:

- **By hand:** **Account settings → API tokens** (or `pnpm admin create-token`). A token can be read-only (`read` scope: acts as viewer everywhere) and limited to one entity or one project. **Rotate** replaces a token with a new one with the same settings.
- **`ag login`:** the CLI opens the browser, the user approves (the page shows a code the terminal printed), and the CLI gets a 90-day token named `ag CLI (<computer>)`.
- **MCP sign-in (OAuth 2.1):** apps that support it (Claude Code, Cursor, VS Code, …) only need the `/mcp` URL. They register themselves, the user approves on a consent page (which shows where the result is sent), and the app gets 1-hour tokens named `MCP: <app>` that renew while it is used (up to 30 days idle). Only one is live per sign-in; revoking it under API tokens disconnects the app. Apps register without signing in, but can't do anything until a user approves them; registration is rate-limited and unused apps are cleaned up.

Instance admins can turn tokens off for a user (this also revokes their live tokens, ends their MCP sign-ins and blocks `ag login`) and list or revoke any user's tokens on **Admin → Users → <user>**. They can't rotate someone's personal token (that would hand them a working credential).

### Service accounts

For CI and team bots, entity admins create **service accounts** under the entity's settings: a non-person member of that one entity that never signs in (no password, no SSO) and acts only through tokens, always limited to its entity. Share projects or artifacts with it like with a person. Entity admins create, rotate and revoke its tokens and can deactivate it.

When an **instance admin** deactivates a service account or turns its tokens off (on **Admin → Users**), it is locked: its tokens are revoked and its entity admins can't reactivate it or create tokens until an instance admin undoes it. Instance admins can also rotate service-account tokens.
