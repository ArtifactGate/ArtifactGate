# Folders inside projects (2026-12-18)

Goal: organize a project's artifacts in folders, at most two levels (entity → project → folder → subfolder). Folders
are share targets, like projects and artifacts.

Status: **approved 2026-12-18** (option A).

## 0. Decided (2026-12-18): A — folder shares add access

- **A. Additive (recommended).** This is how artifact shares inside projects already work. Role on an artifact = the
  highest of its project, folder, subfolder and artifact shares. A folder share gives access *on top of* the project:
  you can give an outsider one folder without showing them the project. Everyone with a role on the project also sees
  every folder in it.
- **B. Restricted folders.** A folder can be marked "restricted", and then project members don't inherit access to it
  (only the folder's own list counts, plus entity and instance admins). This allows folders that are private within a
  project. Every access path then needs a "does inheritance stop here?" step: `effectiveRole`, `artifactsAtLeast`,
  the SQL in `listArtifacts`, search, browse, and the comment stats sums. It costs more and is easier to get wrong.
  It can be added on top of A later.

**A** was chosen.

## 1. Decisions (from review 2026-12-18)

1. **Folders are access targets.** Each folder has its own share list, invites and Google group grants, and shows the
   Share dialog. `share_members` / invites / group grants take `target_type = 'folder'`.
2. **Deleting a folder removes its contents** (subfolder and artifacts). Owner on the folder. It's a soft delete: the
   folder, its subfolder and every artifact in them get one `deleted_at`. Restoring the folder within 30 days brings
   everything back, with its shares. GC purges after 30 days (shares, invites, grants, then the artifacts, as today).
   An artifact restored on its own while its folder is still deleted lands in the nearest live parent (the parent
   folder, else the project root).
3. Editors manage folders. Because a folder now carries access, **creating needs editor on the parent; rename needs
   editor on the folder; delete needs owner on the folder.**
4. **Access follows location.** Moving an artifact into or out of a folder changes who can see it on the next request,
   because nothing about access is cached. A move can widen the audience (out of a narrowly shared folder into the
   project root), so it needs what moving between projects needs today: **owner on the artifact, owner on the source
   folder** (when leaving one), **editor on the destination**. Project and entity owners/admins hold all of these
   already.
5. **A folder is visible only to someone with a role on it.** That means a direct share, a share on its parent folder
   or its project, or entity/instance admin. Someone who only has a subfolder share doesn't see the parent folder or
   the project: paths shown to them are cut at the first level they can see (the same rule as `visibleProjectId`
   today).

## 2. Access model

- `locate` (`src/domain/access.ts`) returns the chain `[project, folder, subfolder?, artifact]` for an artifact, and
  `[project, folder?, folder]` for a folder target. `effectiveRole` takes the highest role across the chain.
  `Target.type` gains `'folder'`.
- `artifactsAtLeast`: one more batched query for folder grants on both levels. Rows carry `folder_id` plus the
  parent's id (`folder_parent_id`, loaded once per batch).
- `listArtifacts` SQL: one more `exists` on folder shares (folder or its parent).
- `visibleProjectId` keeps its job, and `visibleFolderPath(ctx, actor, folderId)` returns only the folders the actor
  can see (`[]`, `[sub]`, or `[folder, sub]`). `getArtifact`/`listArtifacts` return a folder path cut this way.
- Token narrowing: `tokenProjectId` still matches the artifact's project. Tokens narrowed to one folder are out of
  scope.
- `requireEntityCreator`'s "any share in this entity" check also counts folder shares (external collaborator →
  Forbidden, not NotFound).
- Entity browse lists folders the actor can see **but whose project they can't see**, as top-level items (like loose
  artifacts reached through an artifact share). Folders inside a visible project appear only on that project's page.

## 3. Schema: migration `0025_folders`

- `folders`: `id` text pk, `entity_id`, `project_id` → projects, `parent_id` text null → folders, `slug` (unique per
  **entity**, like artifacts: the URL leaves out the project and parent, so a folder-only member never sees their
  slugs, and links survive renames), `name`, `created_by`, `created_at`, `deleted_at` null.
- `artifacts.folder_id` text null → folders. Invariant (domain-checked under the artifact row lock): the folder's
  `project_id` = the artifact's `project_id`.
- Depth 2 is enforced in the domain (a parent must have `parent_id` null).
- Indexes: `folders(project_id)`, `folders(parent_id)`, `artifacts(folder_id)`. MySQL raw SQL for the index on the
  older `artifacts` table (as in `0022`).
- `share_members.target_type` etc. are already `text`: only `src/db/types.ts` unions change.

## 4. Domain: `src/domain/folders.ts`

- [x] `createFolder({ projectId, parentId?, name })`: editor on the parent, project active, depth check, slug unique
      per entity (`uniqueSlug` + `retryOnUnique`). The creator gets an owner share. Audit `folder.created`.
- [x] `resolveFolderPath({ projectId, path: 'a' | 'a/b', createIfMissing })` for MCP and publish. A missing *or
      hidden* level → NotFound (a create would collide with the hidden slug's name → the same NotFound).
- [x] `listFolders(projectId, parentId?)`: the folders the actor sees. `getFolder` (viewer+, NotFound otherwise).
- [x] `renameFolder` (editor, slug kept). `deleteFolder` / `restoreFolder` (owner; one transaction; audit
      `folder.deleted` / `folder.restored`).
- [x] `fileArtifact({ artifactId, folderId | null })`: a move within the project, with the rules in §1.4. Audit
      `artifact.filed` (from/to folder).
- [x] `moveArtifact(…, toFolderId?)`: leaving a project clears the folder. `publishArtifact(…, folderId?)`: editor
      on the folder.
- [x] `restoreArtifact`: if the folder is deleted, the nearest live parent.
- [x] Sharing (`src/domain/sharing.ts`, `group-grants.ts`, invites): accept `folder`, owners manage. No last-owner
      protection (the project's owners stay above it).
- [x] GC: purge expired folders (shares, invites, grants, group cache rows) after their artifacts.
- [x] Audit: `LABELS`, the `folder.` prefix in `AUDIT_GROUPS`, folder names in `enrich` (batched).

## 5. Web

- [x] `folderPath(entitySlug, folderSlug)` = `/e/<e>/f/<folder>` in `src/domain/locate.ts`, plus `folderIdBySlug`
      (unchecked; the caller loads through `getFolder`).
- [x] `src/app/e/[entity]/f/[folder]/`: page + `share/` + `@modal/(.)share` (the same pattern as projects). It lists
      subfolders, then artifacts. The breadcrumb shows only the levels the viewer can see.
- [x] Project page: folders first, then the artifacts at the root. "New folder"; Rename / Delete / Share per folder.
- [x] "Move to folder" on the artifact page and on table rows (`FormSelect`, `NONE` = project root). It offers only
      destinations where the actor is editor+.
- [x] Viewer breadcrumb: the visible path. Search, palette and browse say "in …" with the visible path only.
- [x] Entity browse: folder items for folder-only members (§2).
- [x] Trash / restore: a deleted folder appears as one entry with an item count.

## 6. MCP, CLI, skill, docs (per the CLAUDE.md checklist)

- [x] `publish_artifact`, `list_artifacts`, `move_artifact` take `folder` (`"a"` or `"a/b"`; publish creates missing
      folders). New tools: `list_folders`, `create_folder`, `rename_folder`, `delete_folder`, `restore_folder`.
      `get_artifact` returns `folder` (the visible path or null). The share tools accept a folder target.
- [x] `ag`: `--folder`; `ag folders`, `ag mkdir`, `ag rename-folder`, `ag rmdir`. Bump `VERSION` / `PINS`.
- [x] `SKILL.md` update + version bump / `PINS`. `docs/user/cli.md`, `agents.md` tool table, a user guide page on
      folders and their sharing, and an admin guide note.

## 7. Tests (all three dialects)

- [x] Access: a folder share gives access to its subfolder and artifacts but not siblings; a subfolder share doesn't
      show the parent or the project; the highest role in the chain wins; `artifactsAtLeast` equals `effectiveRole`
      per row (property-style over a fixture with every share combination); read tokens cap; project tokens.
- [x] Location: moving an artifact into a folder gives that folder's members access; moving it out takes access away.
      Move needs owner on the source folder.
- [x] Delete: contents soft-deleted together; restore brings back folder, contents and shares; an artifact restored
      alone falls back to the nearest live parent; GC purges.
- [x] Leaks: folder-only users get NotFound on the project, hidden slugs in `resolveFolderPath`, no hidden names in
      paths, search, browse, tags or audit for entity members without access.
- [x] Depth limit, per-entity slug uniqueness (concurrent creates), archived project refused.
- [x] MCP + `tests/cli.test.ts`; e2e: create a folder, share it with a second user, who sees only that folder.

## 8. Out of scope

- Restricted (non-inheriting) folders — option B in §0, unless chosen.
- Moving a folder between projects or parents.
- Tokens narrowed to a folder; folders for artifacts outside a project; drag-and-drop.

## 9. Build order

1. Migration + access model + domain + tests (all three suites) — the risky part, reviewed on its own.
2. Web pages, share dialog, move, trash.
3. MCP, CLI, skill, docs.
4. e2e, roadmap/backlog update.

## 10. Built (2026-12-18): where it differs from the plan

- Restoring an artifact on its own whose folder is deleted is refused with `Conflict` ("restore that first"). It does
  not fall back to the nearest live parent: restoring the folder brings its artifacts back with it (`deleted_with`), and
  a silent fallback would hand the artifact to different people.
- There is no separate `fileArtifact`: `moveArtifact({ toProjectId?, toFolderId? })` does both, and the picker
  (`moveDestinations`) lists project roots and folders together. The picker is only on the artifact page, not on
  table rows.
- MCP: no `restore_folder` (restoring is web only, from the entity's "Recently deleted"). There is a new `move_artifact`
  tool (`folder`, `project`, `no_project`).
- CLI names: `ag folders`, `ag folder create|rename|delete`, `ag move`, plus `--folder` on `list` / `publish`.
- Search, the ⌘K palette and the Library don't show folder results yet. Moving a folder and tokens narrowed to a
  folder are also not built. All of these are in `docs/backlog.md` (P3).
- e2e covers publishing into a subfolder over MCP, browsing down to it, and creating a folder in the UI. Folder
  sharing for a second user is covered by `tests/folders.test.ts`, not by the browser test.

