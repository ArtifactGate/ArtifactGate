# User docs, CLI, agent skill — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Markdown user guides in `docs/`, a dependency-free CLI `cli/ag.mjs` for agents without MCP, and an agent skill `skills/artifactgate/SKILL.md`.

**Architecture:** The CLI speaks MCP JSON-RPC (`tools/call`, `tools/list`) over `fetch` to the existing stateless `/mcp` endpoint with the same `ag_…` bearer token, so there is no second API. Docs are split out of README into topic files; README keeps a quick start and links.

**Tech Stack:** Node ≥18 (global `fetch`), plain ESM JS, Vitest for the CLI test.

**Spec:** `docs/specs/2026-11-18-docs-cli-skill-design.md`

## Global Constraints
- CLI: one file, zero dependencies, Node ≥18, no build step. Never prints the token.
- Config precedence: flags `--url/--token` > env `AG_URL`/`AG_TOKEN` > `~/.config/artifactgate/config.json` (`{ "url": "...", "token": "..." }`).
- Output: tool result JSON on stdout; errors on stderr; exit 1 on tool/HTTP error, 2 on usage error.
- No app code moves. No server change.
- Docs facts come from code (`src/config.ts`, `scripts/admin.mts`, `src/mcp/server.ts`), not memory.

## Review Focus
- Binary file in a published directory (png) → sent base64, round-trips byte-identical.
- Server 401 (bad token) → stderr says unauthorized + hint to check AG_TOKEN, exit 1, token not echoed.
- Tool error (e.g. `NotFound`) → `isError` result → stderr message, exit 1.
- `publish` of a dir with no `index.html`/`index.md` → server InvalidInput surfaced, exit 1.
- Hidden files / `node_modules` inside a published dir → skipped (dotfiles skipped; document it).

---

### Task 1: CLI `cli/ag.mjs`

**Files:**
- Create: `cli/ag.mjs`
- Test: `tests/cli.test.ts`

**Interfaces:**
- Produces: `export async function main(argv: string[], io?: { fetch?, env?, stdout?, stderr?, readConfig? }): Promise<number>` (exit code). File runs `main` when executed directly.
- Commands → tools: `entities`→list_entities; `projects <entity> [--tag t]... [--any]`→list_projects; `list <entity> [--project p] [--tag]... [--any]`→list_artifacts; `publish <path> --entity e --title t [--project p] [--kind html|markdown] [--tag]... [-m msg]`→publish_artifact (kind inferred: `.md` file or dir with `index.md` → markdown); `update <artifact_id> <path> [-m msg]`→update_artifact; `get <artifact_id> [--version n]`; `read <artifact_id> <path> [--version n] [--out file]`; `comments <artifact_id> [--unresolved] [--version n]`; `comment <artifact_id> <body> [--quote q --file f]`; `reply <comment_id> <body>`; `resolve <comment_id> [--reopen]`; `tags <project|artifact> <target> [--entity e] [tag...]`; `tools` (tools/list); `help`.
- Path: file → `content` (utf8); dir → `files[]` walked recursively, posix relative paths, text by extension utf8 else base64.

- [ ] Step 1: test `tests/cli.test.ts`, injecting `fetch = (url, init) => handleMcp(ctx, new Request(url, init))`, `env = { AG_URL: 'http://localhost:3000', AG_TOKEN }` from `createApiToken`: (a) `publish dir` with `index.html` + `logo.png` (bytes 0..255) → exit 0, stdout JSON has `version:1`; `read <id> logo.png --out f` writes identical bytes; (b) `update` → version 2; (c) `comment` then `comments --unresolved` lists it, `resolve` then `comments --unresolved` is `[]`; (d) bad token → exit 1, stderr matches /unauthorized/, stderr does not contain the token; (e) `get missing` → exit 1, stderr /not_found/i; (f) unknown command → exit 2.
- [ ] Step 2: `pnpm vitest run tests/cli.test.ts` → FAIL (module missing).
- [ ] Step 3: implement. Request: POST `${url}/mcp`, headers `authorization: Bearer`, `content-type: application/json`, `accept: application/json, text/event-stream`, body `{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments}}`. Result text is JSON → pretty-print. Arg parsing via `node:util` `parseArgs`.
- [ ] Step 4: test passes; `pnpm typecheck && pnpm lint`; manual `node cli/ag.mjs help` and against `pnpm dev`.
- [ ] Step 5: commit `feat: ag CLI for agents without MCP`.

### Task 2: Agent skill

**Files:** Create `skills/artifactgate/SKILL.md`
- Frontmatter `name: artifactgate`, `description:` triggers (publish plan/report/mockup to ArtifactGate, read review comments). Body: when to publish, choosing entity/project, update vs new artifact (keep artifact_id), review loop (list_comments unresolved → change → update → reply + resolve), MCP tool table with CLI equivalents, setup check (`ag entities`).
- [ ] Verify every command in the skill runs against `pnpm dev`. Commit `docs: artifactgate agent skill`.

### Task 3: User docs + README trim

**Files:** Create `docs/README.md`, `getting-started.md`, `configuration.md`, `sign-in.md`, `google-groups.md`, `deployment.md`, `using-artifactgate.md`, `agents.md`, `cli.md`, `admin-cli.md`, `development.md`. Modify `README.md`, `.env.example` (only if a var is missing).
- `configuration.md`: every env var read in `src/config.ts` (grep `env.` / helper names) with default and meaning.
- `agents.md`: MCP setup for Claude Code / Codex / Cursor (same snippets as the token page), CLI install (`cp cli/ag.mjs ~/.local/bin/ag && chmod +x`), skill install paths per agent.
- [ ] Link check: script greps `](…md…)` links in `README.md` + `docs/*.md`, asserts targets exist. Every env var in config.ts appears in `configuration.md`. Commit `docs: user guides`.

### Task 4: Housekeeping
- [ ] CLAUDE.md: add Docs/CLI/Skill section (CLI is MCP client, keep commands in sync with `src/mcp/server.ts`; new tool → CLI command + skill + docs/cli.md). Memory `common-tech/memory` note. Roadmap entry in `todo.md` + review. Full `pnpm test`, typecheck, lint. Commit.
