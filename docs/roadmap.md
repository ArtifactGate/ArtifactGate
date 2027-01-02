# ArtifactGate — roadmap

What's done and what's next. Open items: [backlog.md](backlog.md). Plans: [plans/](plans/), designs: [specs/](specs/), spec: [`2026-11-16-artifactgate-design.md`](specs/2026-11-16-artifactgate-design.md). Update in the same commit as the work.

## Next
- [ ] Google groups against a real Workspace (needs one)
- [ ] Then the remaining P3 items from the backlog

## Done
- Phase 1 — Core + MCP: DB (Postgres/SQLite), blob store, entities/projects/artifacts/versions, roles, API tokens, admin CLI
- Phase 2 — Login: OIDC + Google, admission rules, invites, sharing UI, token UI
- Phase 3 — Viewer: isolated content host, Markdown, versions, diff, soft delete + GC, move
- Phase 4 — Comments: anchored threads, resolve, MCP
- Phase 5 — Google group sync + linked domains (not tested on a real Workspace)
- Phase 6 — Tags, browse, search
- Phase 7 — Audit UI, health/ready, rate limits, Docker image, CI, Helm, e2e smoke, backup/restore, SBOM + provenance
- Password login (+ TOTP 2FA later)
- Docs, `ag` CLI, agent skill, built-in guides; `.skill` package + public downloads ([plan](plans/2026-11-25-skill-package-plan.md))
- Mermaid, links between artifacts, pages sidebar, share dialog
- Version tools: restore, download, file diff, `expected_version`
- Agent feedback dispatch queue
- Project rename/archive, browse by comments
- More file types, image region comments
- Ops tools, S3 storage, OpenTelemetry
- More MCP tools, staged uploads, MCP OAuth 2.1, `ag login`/`connect`
- Service accounts, collaboration (activity, drafts, live comments)
- Bug sweep 2026-11-20/21 of deferred review minors
- Daily reports: `fetch()` of data files, partial update; viewer toolbar collapsed by default
- Versioned `ag` CLI and skill (`ag version`, `capabilities.clients`)
- Lower-case file paths (NFC; old versions still matched by any spelling)
- Repo layout cleanup: compose overrides in `deploy/compose/`, tests by layer, `src/web/` by feature ([plan](plans/2026-12-21-repo-layout-plan.md))
- SSO links show a spinner + "Redirecting to <IdP>…" until the browser leaves (`SsoLinks`); provider metadata fetched at startup in the background (`warmDiscovery`) — common-tech `sso-loading-state.md`, `startup-warmup.md`
- Viewer watermark per entity (name, email, UTC time; Present and print too) and public links copyable again by editors + owners ([plan](plans/2026-12-17-watermark-and-public-link-plan.md))
- MySQL 8.0+ / MariaDB 10.11+ (`DB_DIALECT=mysql`)
- Storage: Google Cloud Storage (S3 driver) and Azure Blob (`STORAGE_DRIVER=azure`)
- Local installs: single-user mode (`SINGLE_USER_EMAIL`) and linked local files (`ag watch`)
- Queued-feedback hint in every MCP tool reply
- Git export of artifact history (`ag export`)
- Agent presence in the viewer
- Public read-only links (off unless an entity admin allows them)
- Several replicas: leased background jobs, rate limits in the database
- Per-view analytics (Views page)
- Review 2026-11-28 fixes: security, limits, storage race, read-only image, flakes ([plan](plans/2026-11-28-review-fixes-plan.md))
- Skills over MCP: the agent skill served from `/mcp` (SEP-2640, beta; [plan](plans/2026-11-30-skills-over-mcp-plan.md))
- CI moved from GitHub Actions to self-hosted Woodpecker (`.woodpecker/`: test, MySQL/MariaDB matrix, image with SBOM + provenance)
- Folders inside projects (two levels), each shareable on its own; access follows an artifact's place ([plan](plans/2026-12-18-project-folders-plan.md))
- Phone layout: stacked table rows, wrapping viewer toolbar, touch-size controls (`docs/design.md` §4.3)

## Review notes
Old per-feature review notes (tests, rulings, deferred minors) up to 2026-11-23: `git show e416514:docs/roadmap.md`. New ones: one line per feature here.
- 2026-11-24 daily reports + toolbar ([plan](plans/2026-11-24-daily-reports-and-toolbar-plan.md)): partial merges onto the current version and refuses (`BaseMoved`, retried ×3 without `expected_version`) if another version lands first; e2e not run locally (no network for Google Fonts in the sandbox), CI covers it.
- 2026-11-24 MySQL: inline `references` are ignored by MySQL 8 (MariaDB enforces them) — caught by CI's MySQL 8.4 job only; the plugin now emits table-level foreign keys. Azure driver checked against Azurite 3.38 (real signing), not only the fake.
- 2026-11-28 review fixes ([plan](plans/2026-11-28-review-fixes-plan.md)): all three suites + e2e green locally; e2e now runs the server on a read-only tree; MySQL flakes were 1 600 leaked `t_` databases (helper now drops stale ones). Password reset now revokes API tokens (changed an earlier ruling).
