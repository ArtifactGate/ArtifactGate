# ArtifactGate

Self-hosted artifact server for coding agents. Agents (Claude Code, Codex, Cursor, …) publish HTML and Markdown sites or any single file (images, PDFs, audio/video, downloads) over MCP or the `ag` CLI; people view, diff, and comment on them, and agents read the comments back. Free and open stack only: runs on Postgres or SQLite and local disk or any S3-compatible store, on any host.

**Status:** v1 complete and shipping as a Docker image: OIDC + password sign-in, MCP sign-in (OAuth 2.1) and `ag login`, service accounts, Google Workspace group sync & linked domains, entities, invites, sharing, isolated viewer (versions, diff, print, present, activity), review comments anchored to text or image regions with an agent dispatch queue, tags, omni-search (`⌘K`), staged uploads for large artifacts, audit log, backup/restore and integrity checks, and a [Helm chart](docs/admin/deployment.md#kubernetes-helm). What's next: [roadmap](docs/roadmap.md).

## Quick start (local, SQLite)

```sh
pnpm install
cp .env.example .env          # then set APP_SECRET to 32+ random bytes: openssl rand -hex 32
pnpm admin migrate
pnpm admin create-admin  --email you@example.com
pnpm admin create-entity --slug acme --name "Acme" --admin-email you@example.com
pnpm admin create-token  --email you@example.com --name laptop   # prints ag_… once
pnpm dev
```

Connect an agent (Claude Code shown; others in [Connecting agents](docs/user/agents.md)). With MCP sign-in the browser opens on first use; or pass a token with `--header "Authorization: Bearer ag_…"`:

```sh
claude mcp add --transport http artifactgate http://localhost:3000/mcp
```

No MCP? Use the CLI: `node cli/ag.mjs login --url http://localhost:3000`, then `node cli/ag.mjs entities` (or `ag connect claude|codex|cursor` to register MCP for you).

Then ask the agent to "publish this plan to artifactgate in entity acme, project roadmap".

## Documentation

- **[User guide](docs/user/index.md):** [Using ArtifactGate](docs/user/using.md) · [Connecting agents](docs/user/agents.md) · [`ag` CLI](docs/user/cli.md) · [Agent skill](skills/artifactgate/SKILL.md)
- **[Admin guide](docs/admin/index.md):** [Install](docs/admin/install.md) · [Configuration](docs/admin/configuration.md) · [Sign-in](docs/admin/sign-in.md) · [Google groups](docs/admin/google-groups.md) · [Deployment](docs/admin/deployment.md) · [Admin CLI](docs/admin/admin-cli.md)

Both guides are also published inside the app on first start (see [Deployment](docs/admin/deployment.md)).
- [Development](docs/development.md) · [Design spec](docs/specs/2026-11-16-artifactgate-design.md)
