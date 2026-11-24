# Backlog round 3: agent presence, public links, multi-replica, view analytics

Order (from the owner): presence → public read-only links → multi-replica → per-view analytics. One commit each, CI green before the next.

## 1. Agent presence
- [x] `agent_presence` (artifact_id, token_id, user_id, tool, at; key artifact+token). Written by the MCP `registerTool` wrapper after a successful call that names an artifact (`artifact_id` in the args or the result); API-token callers only; at most every 15 s per artifact+token unless the tool changes.
- [x] `agentPresence(ctx, actor, artifactId)` (viewer+): agents seen in the last 15 min, newest first: token name, owner name, what (tool → plain words), when.
- [x] Viewer: avatar stack at the frame's bottom-right, popover with the list; refreshed by the existing live poll (pulse returns `agents`). GC drops rows older than a day.

## 2. Public read-only links
- [ ] Entity setting `allow_public_links` (default off, entity admins). Artifact owners create one link per artifact (a new one replaces the old) or turn it off; audited.
- [ ] `/pub/<token>`: no sign-in; the latest version in the sandboxed frame, title only. Content token for principal `pub:<linkId>`, re-checked per request. `noindex`, `no-referrer`, token scrubbed from telemetry, per-IP rate limit.
- [ ] Share dialog section for owners; entity settings toggle; docs.

## 3. Multi-replica
- [ ] Background jobs run under a DB lease (`job_leases`): one replica runs each job per interval.
- [ ] `RATE_LIMIT_STORE=database`: rate limits and the password throttle shared through the DB.
- [ ] Helm `replicaCount`; docs.

## 4. Per-view analytics
- [ ] `artifact_views` (artifact, day, viewer key, views, last version, last at): counted when the content host serves the entry page.
- [ ] `/e/<entity>/a/<artifact>/views` for editors+: 30 days, per-day bars, who viewed, public-link views. Pruned with `AUDIT_RETENTION_DAYS`.

## Verify (each item)
typecheck, lint, `pnpm test`, `pnpm test:pg`, `pnpm test:mysql`, build + e2e, CI green after push.
