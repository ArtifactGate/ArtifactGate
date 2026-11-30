# Skills over MCP (SEP-2640)

## Goal
Serve the `artifactgate` skill from `/mcp` through the MCP Skills extension (`io.modelcontextprotocol/skills`). Then clients that support it (Claude Code beta since v2.1.331, Claude connectors, VS Code Copilot) get the skill straight from the server, at the same version as the server, with no download or unzip. The downloads stay as they are, for every other client.

## Status of the standard (checked 2026-11-30)
- SEP-2640 was accepted on 2026-09-13. The extension spec (`modelcontextprotocol/ext-skills`, `specification/beta/skills.mdx`) is still **Beta**, so breaking changes are allowed.
- The TypeScript SDK ships the extension only in v2 (`@modelcontextprotocol/server` 2.4.0, `ext/skills`; `skills.attach` is experimental). We're on `@modelcontextprotocol/sdk` 1.32.2, the last 1.x release, which negotiates protocol `2025-11-25`.

## Decisions
- **Stay on SDK 1.32.2** and register the extension by hand: declare `capabilities.extensions['io.modelcontextprotocol/skills'] = {}` (no `directoryRead`) and add custom handlers for `skills/list` and `skills/get`. SDK v1 already accepts `extensions` and custom methods.
- **We migrate to SDK v2 and its `ext/skills` only after the feature is stable.** That means two things: the extension spec leaves Beta, and the SDK's skills API is no longer marked experimental. Until then the hand-written handlers stay small, and the v2 migration waits in the backlog.
- One skill, `skill://artifactgate/SKILL.md`. Its files are the ones in the `.skill` package: `SKILL.md` and `scripts/ag.mjs`. One function reads them for both the package and MCP (`skillFiles()` in `src/content/downloads.ts`). The files are public, but MCP only serves them to authenticated callers, like every other `/mcp` request.
- Files are exposed as fixed resources (`registerResource`), read through the normal `resources/read`. `SKILL.md` is `text/markdown`. An unknown URI returns `-32602` (the SDK already does this).
- `skills/list` returns `{ skills: [entry] }` with no `nextCursor`. Any `cursor` is invalid (`-32602`), because we never hand one out.
- `skills/get` returns `{ skill: entry }` for that URI, and `-32602` for anything else.
- The entry is `{ uri, frontmatter, resources: [{ uri, digest: 'sha256:<hex>', size }] }`. `frontmatter` is SKILL.md's YAML parsed to JSON. This uses the `yaml` package (ISC, no dependencies), because the spec has hosts compare the front matter field by field.
- No caching fields (`ttlMs`, `cacheScope`, `resultType`): they belong to protocol `2026-07-28`, and we speak `2025-11-25`.
- No SKILL.md change: its "Pick a transport" section already covers MCP.

## Steps
- [x] Backlog: P3 SDK v2 migration, gated on the feature being stable
- [x] `src/content/downloads.ts`: `skillFiles()` shared by the `.skill` package
- [x] `src/mcp/skills.ts`: `attachSkills(server)` (resources, capability, `skills/list`, `skills/get`), called from `buildMcpServer`
- [x] Tests (`tests/mcp-skills.test.ts`): capability declared; list and get entries (digests and sizes match the files, front matter equals the parsed YAML); `resources/read` bytes match the digests; unknown skill/resource/cursor → `-32602`
- [x] Docs: `docs/user/agents.md` (skill section), CLAUDE.md, roadmap
- [x] typecheck, lint, test; run the app and call `/mcp` with a real token (`skills/list`, `resources/read`)

## Review
- Standalone build (what the image runs), real `/mcp` over HTTP with an API token: `initialize` declares `extensions: {"io.modelcontextprotocol/skills": {}}` next to `resources`. `skills/list` digests equal `sha256sum` of `skills/artifactgate/SKILL.md` and `cli/ag.mjs`. `resources/read` returns SKILL.md as `text/markdown`. An unknown skill gives `-32602`, and a call with no token gets 401.
- `pnpm build` must read each file through a fixed path. A read from a variable path made Turbopack trace the whole project, so `SKILL_FILES` holds one `read` function per file. `yaml` is bundled, not traced.
- typecheck, lint and the full SQLite suite pass (897 tests). There's no DB change, so I didn't run Postgres or MySQL.
- Not checked: loading the skill in a real Claude Code (beta, needs an account here) or MCP Inspector.
