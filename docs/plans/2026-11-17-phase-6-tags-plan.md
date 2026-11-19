# ArtifactGate Phase 6 — Tags & Browsing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Projects and artifacts carry entity-scoped tags; the entity page lists projects and loose artifacts together with tag filters (all/any), title search and sort; agents read and set tags over MCP.

**Architecture:** Three tables; domain `src/domain/tags.ts`; listing goes through one new `browseEntity` query that applies visibility rules identical to `listArtifacts`/`listProjects`. Filters live in the URL (`?tags=a,b&match=any&q=…&sort=…&deep=1`) so views are linkable. Tag editing is a small client combobox (shadcn `command` + `popover`) posting to a server action.

**Tech Stack:** existing + shadcn `command`.

**Spec:** `docs/specs/2026-11-16-artifactgate-design.md` §6 Tag/ProjectTag/ArtifactTag, §7.7b.

## Global Constraints

- Tags are entity-scoped; name 1–40 chars, trimmed, case-insensitive unique per entity (`name_key = lower(name)`), displayed as entered. Max 20 tags per target.
- Editor+ on a target can set its tags. Entity members may create new tags by typing; external collaborators can only apply existing tags (Forbidden on unknown names). Entity admins rename, merge, delete tags.
- Filtering: match **all** by default, `match=any` option. Artifacts inside a project do NOT inherit project tags unless `deep=1` ("include artifacts in matching projects").
- Search: case-insensitive substring on title/name (portable: compare `lower(title) like lower(?)` with escaped wildcards).
- Sort: `updated` (default, newest first) or `name`.
- Visibility identical to existing list functions (members see only what's shared with them; entity admins see all).
- Dual dialect; audit `tags.set`, `tag.renamed`, `tag.merged`, `tag.deleted`.

## Review Focus

1. Tag filter must never reveal items the user can't see (counts included). Test in Task 3.
2. `Design` vs `design` vs ` design ` → one tag. Test in Task 2.
3. Merge A into B where an item has both → one B link, no unique-constraint crash. Test in Task 2.
4. Search input `%` / `_` / `\` treated literally. Test in Task 3.
5. External collaborator typing a new tag → Forbidden, nothing created. Test in Task 2.

---

### Task 1: Schema 0004_tags

`tags(id, entity_id → entities cascade, name, name_key, created_by, created_at; unique(entity_id, name_key))`, `project_tags(project_id cascade, tag_id cascade; pk)`, `artifact_tags(artifact_id cascade, tag_id cascade; pk)`; index on `tag_id` for both link tables. Test: unique name_key per entity; cascades. Commit `feat: tags schema`.

### Task 2: Tags domain

**Files:** `src/domain/tags.ts`; Test `tests/tags.test.ts`.

**Interfaces:** `listTags(ctx, actor, entityId): Promise<{ id, name, projectCount, artifactCount }[]>` (counts only over items visible to actor); `setTags(ctx, actor, { target: { type: 'project'|'artifact', id }, names: string[] }): Promise<string[]>` (replaces the set; creates missing tags if allowed); `tagsFor(ctx, targets: Target[]): Promise<Map<string, string[]>>` (batch lookup for lists); `renameTag`, `mergeTags(ctx, actor, { fromId, intoId })`, `deleteTag` (entity admin).

- [ ] Failing tests per Global Constraints + Review Focus 2/3/5 → implement → both dialects → commit `feat: tags domain`.

### Task 3: Browse query

**Files:** `src/domain/browse.ts`; Test `tests/browse.test.ts`.

**Interfaces:** `browseEntity(ctx, actor, { entityId, tags?: string[], match?: 'all'|'any', q?: string, sort?: 'updated'|'name', deep?: boolean }): Promise<BrowseItem[]>` where `BrowseItem = { type: 'project'|'artifact', id, title, kind?: 'html'|'markdown', projectId?: string|null, projectName?: string|null, tags: string[], updatedAt }` — projects plus loose artifacts; with `deep`, artifacts inside projects that match the filter by their project's tags are included (with projectName). Unknown tag names → empty result (not an error).

- [ ] Failing tests: all vs any; deep on/off; search literal `%`; sort; visibility (member without share sees nothing; admin sees all; token narrowing) → implement → both dialects → commit `feat: entity browse with tag filters`.

### Task 4: MCP

`list_projects({ entity, tags?, match? })`, `list_artifacts({ entity, project?, tags?, match? })` gain filters and return `tags`; `set_tags({ target_type, target_id, tags })`; `publish_artifact` accepts `tags?` (applied after publish, same rules). Tests in `tests/mcp.test.ts`. Commit `feat: tag MCP tools`.

### Task 5: UI

- Entity page becomes a single browse list: filter bar (search input, tag chips multi-select via `command` popover, All/Any toggle, "Include artifacts in matching projects" checkbox, sort select), all URL-driven (GET form), clear-filters link; rows show type icon, title, tags as badges, updated date, Share. Empty state for "no matches". The new-project form and "Recently deleted" stay.
- Tag editor (client combobox: pick existing, type to create when allowed) on the project page header and in the viewer's Manage popover; posts to `setTagsForm`.
- Entity settings: "Tags" section for admins (rename inline, merge into…, delete with confirm), showing counts.
- Library rows show tags.
- Action-core tests in `tests/web-actions.test.ts`; Chrome check on a production build. Commit `feat: tags UI and entity browse`.

### Task 6: Wrap-up

Full gate, README (tags + MCP), CLAUDE.md, todo.md review.
