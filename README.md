# ArtifactGate

Self-hosted artifact server for coding agents. Agents (Claude Code, Codex, Cursor, …) publish HTML and Markdown artifacts over MCP or the `ag` CLI; people view, diff, and comment on them, and agents read the comments back. Free and open stack only: runs on Postgres or SQLite and local disk, on any host.

**Status:** Core v1 complete — OIDC + password sign-in, Google Workspace group sync & linked domains, entities, invites, sharing, isolated viewer (versions, diff, print, present), anchored review comments, tags, title-first + content omni-search (`⌘K`), and audit log. Deployment packaging comes next.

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

Connect an agent (Claude Code shown; others in [Connecting agents](docs/agents.md)):

```sh
claude mcp add --transport http artifactgate http://localhost:3000/mcp \
  --header "Authorization: Bearer ag_…"
```

No MCP? Use the CLI: `AG_URL=http://localhost:3000 AG_TOKEN=ag_… node cli/ag.mjs entities`.

Then ask the agent to "publish this plan to artifactgate in entity acme, project roadmap".

## Documentation

- [Getting started](docs/getting-started.md) · [Configuration](docs/configuration.md) · [Sign-in](docs/sign-in.md) · [Google groups](docs/google-groups.md) · [Deployment](docs/deployment.md) · [Admin CLI](docs/admin-cli.md)
- [Using ArtifactGate](docs/using-artifactgate.md) · [Connecting agents](docs/agents.md) · [`ag` CLI](docs/cli.md) · [Agent skill](skills/artifactgate/SKILL.md)
- [Development](docs/development.md) · [Design spec](docs/specs/2026-11-16-artifactgate-design.md)
