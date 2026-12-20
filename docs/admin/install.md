# Install

Runs locally on SQLite and the local disk. Needs Node 26 LTS (26.15.1, see `.nvmrc`) and pnpm 9. Or run the Docker image (see [Deployment](deployment.md)).

```sh
pnpm install
cp .env.example .env          # then set APP_SECRET to 32+ random bytes: openssl rand -hex 32
pnpm admin migrate
pnpm admin create-admin  --email you@example.com
pnpm admin create-entity --slug acme --name "Acme" --admin-email you@example.com
pnpm admin create-token  --email you@example.com --name laptop   # prints ag_… once
pnpm dev                      # http://localhost:3000
```

The database folder and `STORAGE_PATH` are created on first use.

## Sign in to the web UI

You need a sign-in method before you can open the web UI:

- **Quickest for local use:** the stub sign-in provider from the repo, which approves every login as `dev@example.com` (dev only): run `pnpm tsx tests/helpers/stub-idp.ts --serve` and set `OIDC_ISSUER=http://localhost:4000`, `OIDC_CLIENT_ID=dev`, `OIDC_CLIENT_SECRET=dev`, `BOOTSTRAP_ADMIN_EMAIL=dev@example.com`.
- **Real provider:** set up Google, Authentik or any other OIDC provider ([Sign-in](sign-in.md)).
- **Passwords:** set `PASSWORD_PEPPER` to turn on email + password. Accounts are still created from invites only.

The first sign-in with a verified email matching an account created by `pnpm admin` (or `BOOTSTRAP_ADMIN_EMAIL`) is bound to that account.

## Connect an agent

Claude Code, with MCP sign-in (no token to copy: the browser opens on first use, approve it there):

```sh
claude mcp add --transport http artifactgate http://localhost:3000/mcp
```

Or with a token from **Account settings → API tokens** (or `pnpm admin create-token`):

```sh
claude mcp add --transport http artifactgate http://localhost:3000/mcp \
  --header "Authorization: Bearer ag_…"
```

Then ask: *"publish this plan to artifactgate in entity acme, project roadmap"*.

Other agents, agents without MCP (the `ag` CLI) and the agent skill: see **Connecting agents** in the User guide.

## Viewing artifacts locally

Artifacts are served from `v-<id>.content.localhost`. Chrome and Firefox resolve `*.localhost` on their own; Safari doesn't. See [Deployment → Content domain](deployment.md#content-domain).
