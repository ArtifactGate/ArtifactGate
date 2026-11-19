# Artifact shares inside projects — design (2026-11-19)

## Why
Owners want to share one artifact that lives in a project without sharing the whole project. Today an artifact in a project has no share list of its own: every check goes to the project's shares (`src/domain/access.ts` `locate`), and sharing/invites refuse with "share the project instead".

## Goals
- Every artifact (loose or in a project) has its own share list: direct shares, invites, Google group grants.
- Share button on every artifact for owners.
- Someone with access only to an artifact never learns the project exists (no name, slug, id, link).

## Non-goals
- No "deny" or narrowing: an artifact share can only add access, never remove project access.
- No change to project sharing, entity roles, token scoping.

## Approaches
1. **Additive artifact share list (picked).** Same `share_members` / `invites` / `group_grants` rows with `target_type='artifact'`, also used for artifacts in a project. Role = max(project role, artifact role). Reuses all existing machinery.
2. Hidden one-artifact project per shared artifact. Rejected: duplicates project rules, leaks through listings, messy moves.
3. Separate "artifact grants" table. Rejected: a second share mechanism for the same concept.

## Design
1. **Access** (`effectiveRole`): admin/entity-admin → owner as today; else max(role from project share, role from artifact share). Token narrowing unchanged (a project-scoped token still only reaches artifacts in that project). `listArtifacts` SQL mirrors it: project share OR artifact share, regardless of `project_id`.
2. **Who manages an artifact's shares**: anyone with effective role owner on the artifact (so project owners and the artifact's own owners). Last-owner protection applies only to loose artifacts; in a project the project's owners always remain.
3. **Invites and group grants**: the "belongs to a project" refusal goes from `sharing.ts`, `invites.ts` (and any group-grant equivalent). Group grants at artifact scope keep their role cap (viewer/commenter/editor).
4. **UI**: Share button shown to owners on every artifact. On an in-project artifact the share page notes "Members of project X also have access" with a link — shown only to people who can see the project (owners can).
5. **Hiding the project (option B)**: a viewer who has no role on the project sees the artifact as project-less. One helper decides `projectVisible`; the viewer breadcrumb/back link, diff page, library (an artifact-only share shows under "shared with me" as a standalone item), search results, MCP tool output (`project_id`/slug/name) and CLI all use it.
6. **Moves**: moving no longer deletes the artifact's own shares or group grants. Moving to loose still guarantees an owner (creator if still an active entity member, else the mover). Last-owner rules then apply as for any loose artifact.
7. Library "shared with me" lists artifacts shared directly with the user even when they sit in a project.

## Constraints
- Both dialects (SQLite + Postgres); no schema change expected (`share_members.target_type` already allows `artifact`).
- Non-member access stays `NotFound`.
- Audit entries as today (`share.set`, `share.removed`, …).

## Left to the builder
- Exact copy on the share page; where the `projectVisible` helper lives (likely `src/domain/access.ts` or `locate.ts`).
- Whether search needs a per-row check or SQL; follow `listArtifacts`.

## Docs to update
`docs/user/using.md` (sharing), `docs/user/agents.md` + `docs/user/cli.md` if the share tool's wording changes, `skills/artifactgate/SKILL.md`, `docs/roadmap.md`, `docs/backlog.md`.
