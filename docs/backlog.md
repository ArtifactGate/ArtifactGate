# ArtifactGate — backlog

Open items, prioritised. Done list: [roadmap.md](roadmap.md). Tick items in the same commit as the work.

**P1** = needed soon · **P2** = clear value · **P3** = nice to have. Vendor-locked ideas are excluded (free/open stack rule).

## Open

### Artifacts
- [ ] P3 Folders: move a folder (to another parent or project), folder results in ⌘K search, folders under **Library → Shared with me**, tokens narrowed to one folder, a "Move to" picker on table rows (today only on the artifact page)

### Agents
- [ ] P3 WebMCP tools in the viewer
- [ ] P3 Move to MCP TypeScript SDK v2 (`@modelcontextprotocol/server`) and its `ext/skills`, replacing our hand-written Skills extension handlers ([plan](plans/2026-11-30-skills-over-mcp-plan.md)). **Only after the feature is stable:** the Skills extension spec has left Beta and the SDK's skills API is no longer experimental (as of 2026-11-30, both still are).

### Sharing / auth
- [ ] P3 Per-entity sign-in providers

### Ops
- [ ] P3 Signed image (cosign) — skipped for now: keyless leaks the private repo name to Sigstore
- [ ] P2 Postgres 17 → 19: compose files + `.woodpecker/test.yaml` together, with an upgrade note in docs/admin (a new major can't open the old data folder: pg_upgrade or `pnpm admin backup`/`restore`). Dependabot ignores Postgres majors.
- [ ] P3 TypeScript 7: blocked until typescript-eslint supports it ("typescript-eslint does not support TS 7.0", typescript-eslint#10940). Dependabot PR #29 closed with "ignore this major version"; bump by hand then.

### Bugs / known limits
- [ ] P2 Google groups never tested against a real Workspace
- Accepted: a shared NAT behind one bad-token agent gets that IP throttled (documented)
- Accepted: artifact JS can forge the pending comment selection (user sees it before posting)
- Accepted: invite token sits in `login_attempts.return_to` up to 10 min

## Done
Ship: several replicas (leased jobs, shared rate limits), health/ready, multi-arch image, rate limits, CI, Helm chart, e2e smoke, backup/restore, SBOM + provenance, OpenTelemetry, MySQL/MariaDB, Google Cloud Storage + Azure Blob storage.
Agents: `.skill` package (SKILL.md + ag.mjs) and public downloads, skill served over MCP (SEP-2640), presence in the viewer, queued-feedback hint in every tool reply, send feedback to agent, more MCP tools, `expected_version`, staged uploads, MCP OAuth, `ag login`/`connect`.
Artifacts: file types (image/PDF/media), version download, restore, file-level diff, `fetch()` of data files, partial update, lower-case paths, linked local files (`ag watch`), git export (`ag export`).
Viewer: per-view analytics (Views page), comment drafts, live comments, activity tab, image region comments, resolve all, theme toggle, pages menu + deep links, toolbar collapsed by default.
Sharing: public read-only links, single-user mode, per-artifact shares, project rename/archive, comment filters, service accounts, TOTP 2FA, S3 storage, integrity check.
Bugs and review minors from 2026-11-19/20: fixed (old notes: `git show e416514:docs/roadmap.md`).
Review 2026-11-28 ([plan](plans/2026-11-28-review-fixes-plan.md)): staged-upload cross-tenant read, single-user port probe, bounded search/blob writes/MCP replies, S3 GC race, pruning + indexes, batched dispatch auth, CLI timeouts, read-only image, CI gates, test flakes.

## Won't copy (vendor-locked)
WorkOS · Cloudflare (Workers/D1/R2, git mirror, Access) · Pulumi stacks · Claude Code Channels bridge