# Project rename/archive + browse by comments — design (approved 2026-11-20)

Backlog §2 Sharing / organisation: "Project rename, archive/unarchive" and "Browse: filter has open comments, sort by latest comment". Plus the MCP part of "project create/rename" (Agent integration).

## Rename
- Project owners (incl. entity/instance admins, who count as owner) change the **name**; the slug never changes, so every link keeps working. Empty name refused. Audit `project.renamed` (old/new name).
- Web: project page **Manage** popover (owner) → Name field + Save. MCP `rename_project {entity, project, name}`; CLI `ag project rename <entity> <project> <name>`.

## Archive (option A: hidden + read-only)
- `projects.archived_at` (new migration `0010_project_archive`, text ISO, null = active). Owners archive/unarchive; audit `project.archived` / `project.unarchived`.
- **Read-only:** while archived, refused with `Conflict('project is archived')`: publishing a new artifact into it (incl. MCP publish to that project slug), new versions / restores of artifacts in it, moving an artifact into it. Still allowed: viewing, diff, download, comments, sharing, tags, moving an artifact **out**, deleting, unarchive.
- **Hidden:** the entity page leaves archived projects out unless the "archived" chip is on (`?archived=1`); the project page shows an "Archived" badge + a short banner with Unarchive for owners. MCP `list_projects` returns `archived: true|false` and leaves archived ones out unless `include_archived: true`. Artifacts inside stay reachable by link/search.
- MCP `archive_project` / `unarchive_project {entity, project}`; CLI `ag project archive|unarchive <entity> <project>`.

## Browse by comments
- Each entity-page item carries `openComments` (unresolved, not deleted root threads) and `lastCommentAt` (newest non-deleted comment or reply). A project aggregates over its artifacts the viewer can see.
- Filter chip **has open comments** (`?open=1`): only items with `openComments > 0`. Sort chip **comments** (`?sort=comments`): newest `lastCommentAt` first, items without comments last (then by updated). Rows show an open-comment count badge when > 0.
- One grouped query over the visible artifact ids (`inChunks` if large), no per-row queries.

## Approaches
- Archive state: (a) column on `projects`, (b) a tag "archived". **(a)** — enforcement needs a real flag, tags are user-editable.
- Comment stats: (a) SQL aggregate per call, (b) denormalised counters. **(a)** — correct by construction, entity lists are small (browse is already in-memory).

## Builder's calls
Banner wording, chip labels, badge styling, where the CLI subcommand sits.
