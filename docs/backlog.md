# ArtifactGate — backlog

Open items, prioritised. Done list: [roadmap.md](roadmap.md). Tick items in the same commit as the work.

**P1** = needed soon · **P2** = clear value · **P3** = nice to have. Vendor-locked ideas are excluded (free/open stack rule).

## Open

### Artifacts

### Agents
- [ ] P3 WebMCP tools in the viewer

### Sharing / auth
- [ ] P3 Per-entity sign-in providers

### Ops
- [ ] P3 Signed image (cosign) — skipped for now: keyless leaks the private repo name to Sigstore

### Review 2026-11-28 ([plan](plans/2026-11-28-review-fixes-plan.md))
- [x] P1 Staged upload commit reads any blob in the store: accept only received or own-artifact shas, real size = declared
- [ ] P1 Single-user mode: probe the real listen port (`PORT`), refuse on port mismatch / inside a container
- [ ] P1 Non-ASCII search loads every visible artifact's body: SQL pre-filter, bounded rows
- [ ] P1 `storeFiles` writes every file at once: bounded concurrency; staged commit doesn't re-PUT stored content
- [ ] P1 MCP output size: `read_artifact_file` `max_bytes`/`offset`, `get_artifact` reads only text entries, `limit`/`cursor` on list tools, compact JSON
- [ ] P2 GC prunes expired `sessions` and spent/expired `auth_tokens`
- [ ] P2 Indexes: `rate_hits(at)`, `login_attempts(created_at)`, `audit_events(actor_id, at)`
- [ ] P2 Queued-feedback hint and `claim_dispatch` scale with the instance: dispatches first, then batch-authorize
- [ ] P2 S3 GC delete race (HEAD then DELETE): re-check references right before deleting
- [ ] P2 `ag`: request timeout; raw buffers (no triple copy); bounded file reads
- [ ] P2 Image: app code root-owned; Helm `readOnlyRootFilesystem`
- [ ] P2 CI: image needs `test-mysql`; `timeout-minutes`; dev compose Postgres pinned like CI
- [ ] P2 Server actions log the error object (stack), not only the message
- [ ] P2 App-host download: `CSP: sandbox` on the response
- [ ] P2 Password reset revokes API tokens too
- [ ] P3 Escaped `LIKE` prefix for the audit group filter; exact-case `MCP: ` prefix in `pruneOauth`
- [ ] P3 GC purge re-checks `deleted_at < cutoff` in the DELETE
- [ ] P3 `CONTENT_DOMAIN` must not equal or be a parent of the app host
- [ ] P3 Tests: fixed sleeps in e2e / `cli-watch` / lock waits; e2e for staged upload, diff, dispatch, OAuth consent
- [ ] P3 MCP: real server version, `capabilities.tools` from the registered tools, described shared parameters
- [ ] P3 Split `src/web/actions.ts` and `src/web/comments.tsx`; pulse poll in-flight guard
- [ ] P3 Pin `openid-client`, `jose`, MCP SDK exactly; take patch updates

### Bugs / known limits
- [ ] P2 Google groups never tested against a real Workspace
- Accepted: a shared NAT behind one bad-token agent gets that IP throttled (documented)
- Accepted: artifact JS can forge the pending comment selection (user sees it before posting)
- Accepted: invite token sits in `login_attempts.return_to` up to 10 min

## Done
Ship: several replicas (leased jobs, shared rate limits), health/ready, multi-arch image, rate limits, CI, Helm chart, e2e smoke, backup/restore, SBOM + provenance, OpenTelemetry, MySQL/MariaDB, Google Cloud Storage + Azure Blob storage.
Agents: `.skill` package (SKILL.md + ag.mjs) and public downloads, presence in the viewer, queued-feedback hint in every tool reply, send feedback to agent, more MCP tools, `expected_version`, staged uploads, MCP OAuth, `ag login`/`connect`.
Artifacts: file types (image/PDF/media), version download, restore, file-level diff, `fetch()` of data files, partial update, lower-case paths, linked local files (`ag watch`), git export (`ag export`).
Viewer: per-view analytics (Views page), comment drafts, live comments, activity tab, image region comments, resolve all, theme toggle, pages menu + deep links, toolbar collapsed by default.
Sharing: public read-only links, single-user mode, per-artifact shares, project rename/archive, comment filters, service accounts, TOTP 2FA, S3 storage, integrity check.
Bugs and review minors from 2026-11-19/20: fixed (old notes: `git show e416514:docs/roadmap.md`).

## Won't copy (vendor-locked)
WorkOS · Cloudflare (Workers/D1/R2, git mirror, Access) · Pulumi stacks · Claude Code Channels bridge