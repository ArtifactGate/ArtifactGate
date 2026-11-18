# ArtifactGate documentation

ArtifactGate is a self-hosted server where coding agents publish HTML and Markdown artifacts (plans, reports, mockups) and people view, diff and comment on them.

## Run it
- [Getting started](getting-started.md): local install, first admin, first entity, first token
- [Configuration](configuration.md): every environment variable
- [Sign-in](sign-in.md): OIDC providers (Google, Authentik, …), email + password, mail
- [Google groups and linked domains](google-groups.md)
- [Deployment](deployment.md): content domain, Postgres, reverse proxy, backups
- [Admin CLI](admin-cli.md): `pnpm admin …`

## Use it
- [Using ArtifactGate](using-artifactgate.md): entities, projects, sharing, viewer, diffs, comments, tags, audit log
- [Connecting agents](agents.md): MCP setup for Claude Code, Codex, Cursor; the CLI; the agent skill
- [`ag` CLI reference](cli.md)

## Work on it
- [Development](development.md): tests on SQLite and Postgres, stub sign-in provider
- Internal design notes: [design.md](design.md) (UI) and [specs/](specs/) (product design and phase plans)
