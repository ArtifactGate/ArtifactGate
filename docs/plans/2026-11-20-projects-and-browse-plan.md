# Project rename/archive + browse by comments Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Spec:** `docs/specs/2026-11-20-projects-and-browse-design.md`

## Global Constraints
- Both dialects; run `pnpm test` and `pnpm test:pg` (migration). Portable types (`archived_at` text, nullable).
- Access through `requireRole`; non-members NotFound. Audit in the same transaction; labels in `LABELS`.
- Archived refusal = `Conflict('project is archived')` (MCP shows `conflict: project is archived`).
- MCP tool change → `cli/ag.mjs`, `tests/cli.test.ts`, `docs/user/cli.md`, `docs/user/agents.md`, `skills/artifactgate/SKILL.md`.

## Review Focus
1. Every write path into an archived project is refused (publish with projectId, resolveProject createIfMissing on an archived slug, update, restore, move-in) — and nothing else is (comments, move-out, delete, share).
2. Archived projects hidden from the entity list but still reachable by direct link and through their artifacts.
3. Comment stats never count comments on artifacts the viewer can't see, deleted comments, or replies as threads.
4. Sort by comments is stable and puts items without comments last.
5. Rename keeps the slug; a whitespace-only name is refused.

### Task 1: migration + domain (rename, archive, write guards)
Files: `src/db/migrations/0010_project_archive.ts`, `src/db/migrate.ts`, `src/db/types.ts` (`archived_at: string | null`), `src/domain/projects.ts` (`Project.archived_at`; `renameProject(ctx, actor, {projectId, name})`, `setProjectArchived(ctx, actor, {projectId, archived})`, `assertProjectActive(ctx, projectId)`), `src/domain/artifacts.ts` (guards in `publishArtifact`, `insertVersion` callers, `moveArtifact` target), `src/domain/audit-log.ts` labels; tests `tests/projects.test.ts` (new).
- [ ] Tests RED: rename (owner ok, slug kept, editor Forbidden, stranger NotFound, blank InvalidInput, audit row); archive/unarchive (owner, audit, idempotent); archived refuses publish-into, update, restore, move-in with Conflict; allows comment, move-out, delete; unarchive re-enables publish.
- [ ] Implement → GREEN; `pnpm test` + `pnpm test:pg`. Commit.

### Task 2: browse comment stats + archived filter
Files: `src/domain/browse.ts` (`BrowseFilter` adds `archived?: boolean`, `openOnly?: boolean`, `sort` adds `'comments'`; `BrowseItem` adds `archived?: boolean`, `openComments: number`, `lastCommentAt: string | null`), helper `commentStats(ctx, artifactIds) → Map<id, {open, last}>` in `src/domain/comments.ts`; tests in `tests/browse.test.ts`.
- [ ] Tests RED: archived hidden by default, shown with `archived`; openComments counts unresolved non-deleted roots only; project aggregates visible artifacts; `openOnly`; `sort: 'comments'` order + no-comment items last. Implement → GREEN. Commit.

### Task 3: web
Files: `src/app/e/[entity]/page.tsx` (chips: has open comments, sort comments, archived; badge), `src/app/e/[entity]/p/[project]/page.tsx` (Manage popover: rename + archive/unarchive; Archived badge + banner), `src/web/actions.ts` (`renameProjectAction/Form`, `setProjectArchivedAction/Form`), tests in `tests/web-actions.test.ts`.
- [ ] Action tests RED → GREEN; typecheck/lint; live Chrome check. Commit.

### Task 4: MCP + CLI + docs
Files: `src/mcp/server.ts` (`rename_project`, `archive_project`, `unarchive_project`; `list_projects` `archived` + `include_archived`), `cli/ag.mjs`, tests `tests/mcp.test.ts`, `tests/cli.test.ts`; docs/user (`using.md`, `agents.md`, `cli.md`), skill, CLAUDE.md, backlog + roadmap.
- [ ] Tests RED → GREEN; full suites both dialects; build. Commit.
