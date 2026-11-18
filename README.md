# ArtifactGate

Self-hosted artifact server for coding agents. Agents (Claude Code, Codex, Cursor, …) publish HTML and Markdown artifacts over MCP; people view, diff, and comment on them. Free and open stack only: runs on Postgres or SQLite and local disk, on any host.

Design: [`docs/specs/2026-11-16-artifactgate-design.md`](docs/specs/2026-11-16-artifactgate-design.md).

**Status:** Core v1 complete — OIDC + password sign-in, Google Workspace group sync & linked domains, entities, invites, sharing, isolated viewer (versions, diff, print, present), anchored review comments, tags, title-first + content omni-search (`⌘K`), and audit log. Deployment packaging comes next.

## Quick start (local, SQLite)

```sh
pnpm install
cp .env.example .env          # then set APP_SECRET to 32+ random bytes: openssl rand -hex 32
mkdir -p data
pnpm admin migrate
pnpm admin create-admin  --email you@example.com
pnpm admin create-entity --slug acme --name "Acme" --admin-email you@example.com
pnpm admin create-token  --email you@example.com --name laptop   # prints ag_… once
pnpm dev
```

Connect an agent (Claude Code shown):

```sh
claude mcp add --transport http artifactgate http://localhost:3000/mcp \
  --header "Authorization: Bearer ag_…"
```

Then ask the agent to "publish this plan to artifactgate in entity acme, project roadmap".

## Sign-in setup

Sign-in is OIDC (SSO), email + password, or both. The OIDC callback URL to register with any provider is `${APP_URL}/auth/callback` (e.g. `http://localhost:3000/auth/callback`).

**First admin.** Set `BOOTSTRAP_ADMIN_EMAIL`: the first login with that (verified) email becomes instance admin. Or run `pnpm admin create-admin --email you@example.com` before the first login: a user created by the CLI (instance admin, or entity admin via `create-entity --admin-email`) has no login yet, so their first sign-in with a verified matching email binds that login to the account. Once an account has a login, another provider with the same email must be linked while signed in (Account → Linked accounts).

**Providers.** Add them in the web UI under Admin → Login providers, or seed one at startup with `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` (or `OIDC_CLIENT_SECRET_FILE`) and optionally `OIDC_NAME`.

**Google.** In Google Cloud console → APIs & Services → Credentials, create an OAuth client of type "Web application". Add the callback URL as an authorized redirect URI. Issuer: `https://accounts.google.com`.

**Authentik.** Create an OAuth2/OpenID provider and an application using it; set the redirect URI to the callback URL. Use the provider's "OpenID Configuration Issuer" as the issuer (it ends with `/`).

**Invites** always show a copy-able link. With SMTP configured they are also emailed.

### Email + password

Off until you set `PASSWORD_PEPPER` (32+ random bytes, e.g. `openssl rand -hex 32`; `PASSWORD_PEPPER_FILE` works too). Then:

- Accounts are still invite-only: an invite link opened while signed out offers "Create an account" (name + password). That does **not** prove the email (whoever sent the invite also has the link): with SMTP a confirmation link is mailed; until it's used, no SSO login joins that account and "add by email" sends an invite instead.
- Passwords: 12–128 characters, not a common password, not containing the email's name. Stored as `bcrypt(HMAC-SHA256(pepper, password))`, cost `BCRYPT_ROUNDS` (default 12).
- 5 wrong passwords per email (and per client IP, if `CLIENT_IP_HEADER` is set) lock sign-in for 15 minutes.
- Account → Password: set (SSO users, within 10 minutes of signing in) or change a password, confirm the email. Setting, changing or resetting signs out the other browsers.
- **Offboarding:** deactivate the user in ArtifactGate too. Removing them at your IdP stops SSO, not a password they set.
- Changing `PASSWORD_PEPPER` without raising `PASSWORD_PEPPER_VERSION` is detected (a fingerprint per version is stored): password sign-in is refused and the log says why.
- An SSO login whose verified email matches a password account that has no SSO link yet joins that account, but only if the account's email is confirmed.
- Forgot password emails a 1-hour link (needs SMTP); using it also confirms the email. Without SMTP, an instance admin makes a reset link on the user's admin page and sends it by hand (that one doesn't confirm the email).

> **Back up the pepper.** Without it no password can be checked: every password sign-in fails (SSO keeps working). Lost pepper = everyone resets.

**Rotating the pepper:** move the current values to `PASSWORD_PEPPER_PREVIOUS` + `PASSWORD_PEPPER_PREVIOUS_VERSION`, set a new `PASSWORD_PEPPER` and a higher `PASSWORD_PEPPER_VERSION`, restart. Each user is re-hashed with the new pepper at their next sign-in. Drop the previous pepper once old hashes are gone (`select count(*) from password_credentials where pepper_version = <old>`); anyone still on it then needs a reset link.

**Mail:** `SMTP_URL=smtp://user:pass@host:587` (or `smtps://…:465`; `SMTP_URL_FILE` works) and `MAIL_FROM="ArtifactGate <noreply@example.com>"`. A failed send is logged and the UI shows the link to copy instead.

**Client IP:** set `CLIENT_IP_HEADER` to the header your reverse proxy sets (`cf-connecting-ip` behind Cloudflare, `x-forwarded-for` behind nginx/Traefik — the last entry is used). Unset = no per-IP limits; never point it at a header clients can send straight to the app.

### Local dev with the stub IdP

```sh
pnpm tsx tests/helpers/stub-idp.ts --serve      # :4000, user dev@example.com (STUB_PORT, STUB_EMAIL)
# in .env (any client id/secret is accepted):
#   OIDC_ISSUER=http://localhost:4000
#   OIDC_CLIENT_ID=dev
#   OIDC_CLIENT_SECRET=dev
#   BOOTSTRAP_ADMIN_EMAIL=dev@example.com
```

### Google Workspace groups and linked domains

Lets entity admins and project/artifact owners give access to a Google group, and instance admins link a Workspace domain to an entity. Uses the Admin SDK **Directory API** (free on every Workspace and Cloud Identity edition).

Setup (one time, needs a Workspace super admin):
1. Google Cloud console → enable the **Admin SDK API** in a project.
2. Create a service account; add a **JSON key**.
3. Admin console → Security → Access and data control → API controls → **Domain-wide delegation** → add the service account's client ID with scope `https://www.googleapis.com/auth/admin.directory.group.readonly`.
4. Set `GOOGLE_SERVICE_ACCOUNT_JSON` (or `GOOGLE_SERVICE_ACCOUNT_JSON_FILE`) to the key and `GOOGLE_ADMIN_SUBJECT` to an admin account the service account acts as (it needs to be able to read groups). Optional `GROUP_SYNC_INTERVAL` (minutes, default 15). Restart; Admin → Sign-in providers shows the status.

How it behaves:
- Only people who sign in **with Google** get group or domain access (matched on their Google account's email). Password and other-provider accounts never do.
- A new group starts at the lowest role (entity **member**, project/artifact **viewer**); whoever manages it raises the role on the same page. Groups never make anyone an owner.
- Access is checked at each Google sign-in (nested groups included) and every sync. Someone who leaves the group loses that access at the next sync; access given directly or by invite is never touched.
- If Google can't be reached or refuses, nothing is removed: the group shows the error and keeps its last-known members.
- Linked domains (instance admins, on the entity's settings): Google Workspace users of that domain join as members when they sign in. Personal Google accounts never qualify, even with a matching address.
- Limits: group members outside your domain are only recognised as direct members of the granted group (not via nested groups). The sync runs inside the app: one replica. `pnpm admin group-sync` runs it by hand.

## Viewing artifacts (content domain)

Artifacts are untrusted HTML written by agents, so they never run on the app's own address. Each version is served from
its own subdomain of `CONTENT_DOMAIN` — `https://v-<versionId>.<CONTENT_DOMAIN>/t/<token>/…` — inside a sandboxed frame,
with a short-lived link token instead of cookies.

- **Production:** use a separate domain you control (e.g. `CONTENT_DOMAIN=usercontent.example.net`, not a subdomain of the app),
  with a **wildcard DNS record and wildcard TLS certificate** for `*.usercontent.example.net` pointing at the same server.
- **Local dev:** the default `CONTENT_DOMAIN=content.localhost` works in Chrome and Firefox (they resolve `*.localhost`
  automatically). Safari doesn't — use Chrome, or set `CONTENT_DOMAIN` to a name that resolves to 127.0.0.1 with wildcards
  (e.g. `127-0-0-1.nip.io`).
- Deleted artifacts can be restored for 30 days (entity page → Recently deleted). After that, a daily cleanup removes them
  and any unreferenced files; run it by hand with `pnpm admin gc`.

## Postgres

Set `DB_DIALECT=postgres` and `DATABASE_URL=postgres://user:pass@host:5432/db`. Migrations run on startup.

## MCP tools

`list_entities`, `list_projects`, `list_artifacts`, `publish_artifact`, `update_artifact`, `get_artifact`, `read_artifact_file`, `search`.

Search: `search` searches accessible entities, projects and artifact titles + prose content across entities (or scoped to `entity`), ranking title matches strictly ahead of content matches and returning highlighted excerpt snippets.

Tags: `list_projects` / `list_artifacts` accept `tags` + `match` (`all`/`any`) and return each item's tags; `set_tags` replaces tags on a project or artifact; `publish_artifact` takes `tags`.

Review loop: `list_comments` (threads with replies, pinned quotes, resolved state), `add_comment`, `reply_comment`, `resolve_comment`. Ask your agent to "read the open comments on that artifact and address them", then publish a new version and resolve the threads.

## Tags & search

Projects and artifacts can carry tags. Tags belong to an entity, and matching ignores case. Editors set tags from the project page or the artifact viewer; entity members can create new tags by typing them, outside collaborators can only reuse existing ones. The entity page filters by tags (all or any), searches titles and artifact content (ranking title matches first), sorts, and can include artifacts inside matching projects; filters live in the URL so a view can be shared. Entity admins rename, merge and delete tags in Entity settings.

From any signed-in page, press `⌘K` (or `Ctrl+K`) — or click **Search…** in the top bar — to run global Omni-Search across all entities, projects, and artifacts by title and content.

## Comments

Anyone with commenter access or above can comment on an artifact in the viewer's Comments panel. Select text inside the artifact to pin a comment to it; clicking a pinned quote highlights it again. Threads carry forward to later versions (marked "on v1") and say when the quoted text no longer exists. Comment bodies are markdown (no raw HTML or images).

## Audit log

Every change (sign-ins, tokens, sharing, invites, publishing, comments, tags, admin actions) is recorded. Instance admins read it under **Admin → Audit log**; entity admins see their entity's events under **Entity settings → Activity**. Filter by date, person (including their API tokens), action group and entity, and export the filtered view as CSV (max 50 000 rows; the export is itself logged).

Events older than `AUDIT_RETENTION_DAYS` (default 365) are deleted by the daily cleanup (`pnpm admin gc` runs it by hand).

## Development

In `pnpm dev`, CSS file names aren't content-hashed and Chrome can keep serving an old stylesheet after changes (pages look unstyled). Hard-reload the affected page (Cmd+Shift+R), or preview with `pnpm build && pnpm start`.

```sh
pnpm test                                         # SQLite
docker compose -f docker-compose.dev.yml up -d
pnpm test:pg                                      # Postgres
pnpm typecheck && pnpm lint
```
