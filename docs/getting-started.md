# Getting started

Runs locally on SQLite and the local disk. Needs Node 20.9+ and pnpm.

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

- **Quickest for local use:** run the stub sign-in provider (see [Development](development.md#local-sign-in-with-the-stub-provider)). It signs you in as `dev@example.com`.
- **Real provider:** set up Google, Authentik or any other OIDC provider ([Sign-in](sign-in.md)).
- **Passwords:** set `PASSWORD_PEPPER` to turn on email + password. Accounts are still created from invites only.

The first sign-in with a verified email matching an account created by `pnpm admin` (or `BOOTSTRAP_ADMIN_EMAIL`) is bound to that account.

## Connect an agent

Claude Code:

```sh
claude mcp add --transport http artifactgate http://localhost:3000/mcp \
  --header "Authorization: Bearer ag_…"
```

Then ask: *"publish this plan to artifactgate in entity acme, project roadmap"*.

Other agents, agents without MCP (the `ag` CLI) and the agent skill: [Connecting agents](agents.md).

## Viewing artifacts locally

Artifacts are served from `v-<id>.content.localhost`. Chrome and Firefox resolve `*.localhost` on their own; Safari doesn't. See [Deployment → Content domain](deployment.md#content-domain).
