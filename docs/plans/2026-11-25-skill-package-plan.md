# Skill package + public downloads (backlog P1 ×2)

## Goal
1. Ship the agent skill as one `.skill` package (the zip format Claude apps install): `artifactgate/SKILL.md` + `artifactgate/scripts/ag.mjs`.
2. Downloads need no sign-in, so an agent or a new teammate can fetch them with a plain link (`curl`).

## Decisions
- One package, `GET /downloads/artifactgate.skill` (`application/zip`). Built in memory from the shipped files with `zip()` (`src/content/zip.ts`), fixed mtime so the bytes are stable, cached for the process (files are fixed for its lifetime, like `clientVersions`).
- `ag.mjs` and `SKILL.md` stay downloadable on their own (CLI users without a skills folder).
- All of `/downloads/*` becomes public: the package contains both files anyway, and nothing in them is secret (no URLs, tokens or instance data). Allowlist unchanged apart from the new name. `cache-control: public, max-age=300`.
- `capabilities.clients.skill` gains `package` (URL of the `.skill`).
- SKILL.md: CLI fallback `node <this skill's folder>/scripts/ag.mjs` when `ag` isn't on PATH; drop "sign-in needed". Version bump + PINS.
- User guide links the package as `../../skills/artifactgate` (the folder on GitHub) → rewritten to `/downloads/artifactgate.skill` in the app.

## Steps
- [x] `src/content/downloads.ts`: `artifactgate.skill` entry (built zip)
- [x] `src/app/downloads/[file]/route.ts`: no session; public cache
- [x] `src/mcp/server.ts`: `clients.skill.package`
- [x] SKILL.md wording + version; PINS
- [x] Docs: `docs/user/agents.md`, `docs/admin/deployment.md`, `CLAUDE.md`; builtin-docs + docs test link mapping
- [x] Tests: package contents (unzip), route without session, capabilities
- [x] typecheck, lint, test; run the app and `curl` all three downloads signed out; `claude` skill install check (unzip layout)
- [x] Backlog/roadmap tick

## Review
- Real app (standalone build, as the image runs it): all three downloads 200 signed out, others 404; the package unzips (Python `zipfile`, integrity OK) to the two shipped files byte for byte, same bytes on every request; `node artifactgate/scripts/ag.mjs version` works from the package; `capabilities.clients.skill.package` set. Full suite (SQLite) + e2e green; no DB change, so no Postgres/MySQL run.
- Not checked: uploading the package into a Claude app (no account here); the layout follows the `.skill` format (skill folder at the zip's top).
