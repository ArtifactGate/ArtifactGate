# ArtifactGate — Phase 7a: Audit log screen

**Goal:** Admins can see, filter and export who did what, and old events are pruned per `AUDIT_RETENTION_DAYS`.

**Today:** ~40 actions are written to `audit_events` (at, actor_type user|token|system, actor_id, action, target_type/id, entity_id, ip, metadata JSON). Indexes on `at` and `(entity_id, at)`. `AUDIT_RETENTION_DAYS` (default 365) is parsed in config but nothing prunes. No screen.

## Scope

1. **Instance view** `/admin/audit` (instance admins): every event.
2. **Entity view** `/e/<slug>/settings` → "Activity" tab (entity admins): only events with that `entity_id`. *(Owner to confirm.)*
3. **Columns:** time · actor (name + email; token → "Claude Code token · alice@…"; system → "System") · action (readable label, e.g. "Published artifact") · target (linked by current readable URL when it still exists and the viewer may see it, else type + short id) · entity (instance view only) · IP · details (metadata, expandable).
4. **Filters (in the URL, shareable):** from / to date, actor email, action group (Sign-in, Users, Tokens, Sharing & invites, Artifacts, Projects, Comments, Tags, Entities, System), entity (instance view). Newest first, 50 per page, keyset paging on `(at, id)` ("Older" / "Newer").
5. **CSV export** with the same filters: `GET /admin/audit/export` and the entity equivalent, max 50 000 rows (says so if truncated), CSV-injection safe (cells starting `= + - @` tab/CR prefixed with `'`), raw ids + names. The export itself is audited (`audit.exported`).
6. **Retention:** `runGc` (daily) deletes events older than `AUDIT_RETENTION_DAYS`, then records `audit.pruned { deleted }`. `0` is rejected by config already (positive int).

## Rules

- Domain `src/domain/audit.ts`: `listAudit(ctx, actor, filter)` authorizes first (instance admin, or entity admin for `entityId`), non-admin → NotFound for entity scope / Forbidden at instance scope; actor via API token → refused (UI-only feature).
- Target links resolve through existing access checks (no leaking names of items the viewer can't see — entity admins can see all in their entity, so this matters only for cross-entity targets).
- Both dialects; actor email filter case-insensitive; date filter on ISO strings.

## Tasks

1. Domain: `listAudit` + `auditCsv` (+ label map, groups) + prune in `runGc` — tests (authz, filters, paging, CSV escaping, prune boundary, export audited).
2. Instance page + export route; entity "Activity" tab + export route.
3. Admin dropdown/Admin page link; CLAUDE.md, README; Chrome check on :3100; full gate both dialects; Opus review.
