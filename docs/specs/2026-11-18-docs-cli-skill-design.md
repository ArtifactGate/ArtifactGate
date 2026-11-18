# User docs, CLI, agent skill — Design

**Date:** 2026-11-18 · **Status:** approved

## Intent
Explain how to run and use ArtifactGate in Markdown inside the repo (GitHub renders it), and let coding agents without MCP support use it via a CLI. Ship a skill so agents know the workflow.

## Goals / non-goals
- Goals: user guides in `docs/`; slim README pointing at them; one-file CLI `cli/ag.mjs`; skill `skills/artifactgate/SKILL.md`.
- Non-goals: GitHub Pages / site generator (repo is private, Pages needs a paid plan); npm publishing; moving app code; serving CLI/skill from the server (add if teammates lack repo access).
- Anti-goals: a second agent API next to MCP (CLI must reuse `/mcp`, same tokens, same authz); docs drifting from README (README keeps only quick start + links).

## Approaches
- A (picked): new folders beside the app, no app moves. B (full monorepo `apps/server`, `packages/cli`) rejected: rewrites every path for no user-facing gain. GitHub Pages + VitePress dropped after finding the repo is private.
- CLI as MCP SDK client in a pnpm workspace package rejected for a dependency-free file speaking MCP JSON-RPC over `fetch` (server is stateless Streamable HTTP with JSON responses).

## Design
- `docs/`: README (index), getting-started, configuration, sign-in, google-groups, deployment, using-artifactgate, agents, cli, admin-cli, development. `design.md` + `specs/` stay internal.
- CLI: Node ≥18, `AG_URL`/`AG_TOKEN` or `~/.config/artifactgate/config.json`. Commands map 1:1 to MCP tools; `publish`/`update` read a file or directory (binary → base64). JSON on stdout, errors on stderr, non-zero exit on failure.
- Skill: when to publish, review loop, MCP tool names, CLI equivalents.
- Verification: test runs the CLI against the real MCP handler; docs link check.
