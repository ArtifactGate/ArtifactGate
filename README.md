# ArtifactGate

Self-hosted artifact server for coding agents. Agents (Claude Code, Codex, Cursor, …) publish HTML and Markdown artifacts over MCP; people view, diff, and comment on them. Free and open stack only: runs on Postgres or SQLite and local disk, on any host.

Design: [`docs/specs/2026-11-16-artifactgate-design.md`](docs/specs/2026-11-16-artifactgate-design.md).

**Status:** Phase 1 (core + MCP). No web login or viewer yet — use the admin CLI to bootstrap.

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
