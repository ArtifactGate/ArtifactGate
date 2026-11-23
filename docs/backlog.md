# ArtifactGate — backlog

Open items, prioritised. Done list: [roadmap.md](roadmap.md). Tick items in the same commit as the work.

**P1** = needed soon · **P2** = clear value · **P3** = nice to have. Vendor-locked ideas are excluded (free/open stack rule).

## Open

### Artifacts
- [ ] P1 **`fetch()` of data files** (daily reports): sandboxed content can't `fetch('data.json')` — no CORS header. Add `access-control-allow-origin: *` on non-HTML content.
- [ ] P1 **Partial update** (daily reports): updates must resend every file. Allow sending only changed files; keep the rest.
- [ ] P3 Reject paths that collide by case or Unicode normalisation
- [ ] P3 Linked local files: watch a file, save changes as versions (local installs)

### Agents
- [ ] P3 Agent presence (avatar + activity)
- [ ] P3 WebMCP tools in the viewer
- [ ] P3 Tell the agent about queued feedback in any tool reply

### Sharing / auth
- [ ] P3 Public read-only links (spec said skip; only if wanted)
- [ ] P3 Single-user mode (no login on loopback)
- [ ] P3 Per-entity sign-in providers

### Ops
- [ ] P3 Signed image (cosign) — skipped for now: keyless leaks the private repo name to Sigstore
- [ ] P3 GCS / Azure Blob storage drivers
- [ ] P3 Multi-replica: leader-locked jobs, shared rate limiter
- [ ] P3 MySQL / MariaDB / SQL Server / Oracle
- [ ] P3 Git export of artifact history
- [ ] P3 Per-view analytics

### Bugs / known limits
- [ ] P2 Google groups never tested against a real Workspace
- Accepted: a shared NAT behind one bad-token agent gets that IP throttled (documented)
- Accepted: artifact JS can forge the pending comment selection (user sees it before posting)
- Accepted: invite token sits in `login_attempts.return_to` up to 10 min

## Done
Ship: health/ready, multi-arch image, rate limits, CI, Helm chart, e2e smoke, backup/restore, SBOM + provenance, OpenTelemetry.
Agents: send feedback to agent, more MCP tools, `expected_version`, staged uploads, MCP OAuth, `ag login`/`connect`.
Artifacts: file types (image/PDF/media), version download, restore, file-level diff.
Viewer: comment drafts, live comments, activity tab, image region comments, resolve all, theme toggle, pages menu + deep links.
Sharing: per-artifact shares, project rename/archive, comment filters, service accounts, TOTP 2FA, S3 storage, integrity check.
Bugs and review minors from 2026-11-19/20: fixed (old notes: `git show e416514:docs/roadmap.md`).

## Won't copy (vendor-locked)
WorkOS · Cloudflare (Workers/D1/R2, git mirror, Access) · Pulumi stacks · Claude Code Channels bridge