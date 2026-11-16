# ArtifactGate

Self-hosted artifact server for coding agents. Agents (Claude Code, Codex, Cursor, …) publish HTML and Markdown artifacts over MCP; people view, diff, and comment on them. Free and open stack only: runs on Postgres or SQLite and local disk, on any host.

Design: [`docs/specs/2026-11-16-artifactgate-design.md`](docs/specs/2026-11-16-artifactgate-design.md).

**Status:** Phase 2 (login + web UI: sign-in, users, entities, invites, sharing). The artifact viewer comes in Phase 3.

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

Sign-in is OIDC. The callback URL to register with any provider is `${APP_URL}/auth/callback` (e.g. `http://localhost:3000/auth/callback`).

**First admin.** Set `BOOTSTRAP_ADMIN_EMAIL`: the first login with that (verified) email becomes instance admin. Or run `pnpm admin create-admin --email you@example.com` before the first login: a user created by the CLI (instance admin, or entity admin via `create-entity --admin-email`) has no login yet, so their first sign-in with a verified matching email binds that login to the account. Once an account has a login, another provider with the same email must be linked while signed in (Settings → Accounts).

**Providers.** Add them in the web UI under Admin → Login providers, or seed one at startup with `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` (or `OIDC_CLIENT_SECRET_FILE`) and optionally `OIDC_NAME`.

**Google.** In Google Cloud console → APIs & Services → Credentials, create an OAuth client of type "Web application". Add the callback URL as an authorized redirect URI. Issuer: `https://accounts.google.com`.

**Authentik.** Create an OAuth2/OpenID provider and an application using it; set the redirect URI to the callback URL. Use the provider's "OpenID Configuration Issuer" as the issuer (it ends with `/`).

**Invites** are copy-a-link: ArtifactGate does not send email.

### Local dev with the stub IdP

```sh
pnpm tsx tests/helpers/stub-idp.ts --serve      # :4000, user dev@example.com (STUB_PORT, STUB_EMAIL)
# in .env (any client id/secret is accepted):
#   OIDC_ISSUER=http://localhost:4000
#   OIDC_CLIENT_ID=dev
#   OIDC_CLIENT_SECRET=dev
#   BOOTSTRAP_ADMIN_EMAIL=dev@example.com
```

## Postgres

Set `DB_DIALECT=postgres` and `DATABASE_URL=postgres://user:pass@host:5432/db`. Migrations run on startup.

## MCP tools

`list_entities`, `list_projects`, `list_artifacts`, `publish_artifact`, `update_artifact`, `get_artifact`, `read_artifact_file`.

## Development

```sh
pnpm test                                         # SQLite
docker compose -f docker-compose.dev.yml up -d
pnpm test:pg                                      # Postgres
pnpm typecheck && pnpm lint
```
