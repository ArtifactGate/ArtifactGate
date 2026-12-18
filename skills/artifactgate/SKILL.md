---
name: artifactgate
description: Publish HTML or Markdown artifacts (plans, reports, mockups, specs, review docs) to an ArtifactGate server so people can view, diff and comment on them, check queued agent feedback dispatches, and read their review comments back. Use when the user says "publish/share/post this to ArtifactGate", "put this plan where the team can review it", "check ArtifactGate inbox / queued feedback", "check the comments on that artifact", or "address the review feedback". Works over MCP (artifactgate tools) or, when MCP isn't available, the `ag` CLI.
metadata:
  version: "2026-12-18"
---

# ArtifactGate

ArtifactGate is a self-hosted server where agents publish artifacts and people review them. Every publish is a new immutable **version**; people see a link, diff versions, and leave comments pinned to quoted text or to a point/region of an image.

## Pick a transport

1. **MCP** — if tools named `publish_artifact`, `list_comments`, … are available (server name usually `artifactgate`), use them.
2. **CLI** — otherwise run `ag` in the shell (not on PATH? this skill's package ships it: `node <this skill's folder>/scripts/ag.mjs`). Check it works first: `ag entities`. If that fails with "no server configured" or "unauthorized", stop and ask the user for the server URL and an API token (they create one under Account settings → API tokens); never invent one. Never print or log the token.

Both return the same JSON.


## Stay current

This skill's version is `metadata.version` above. `capabilities` returns `clients.skill.version` (and `clients.ag.version` for the CLI, which `ag version` compares for you). If the server's is newer, tell the user once that an updated skill is at `clients.skill.package` (a `.skill` package; `clients.skill.download` is the bare `SKILL.md`), then carry on with this one.

## Where things go

- **Entity** = an organization (slug like `acme`). Run `list_entities` / `ag entities` if you don't know it; if there's exactly one, use it.
- **Project** = optional group inside an entity (slug like `roadmap`). Publishing to an unknown project name creates it. Omit it for an entity-level artifact.
- **Folder** = optional, inside a project, two levels at most: `folder: "reports"` or `"reports/2026"` with `project` (missing folders are created on publish). Folders are shared on their own: whoever has access to a folder sees what's in it, so filing or moving an artifact changes who can see it — only move when asked. Someone shared on a folder alone (not its project) passes the folder's slug without `project` (`list_folders {entity}` shows them).
- **Kind** = `html` or `markdown` (a page or site: a single body becomes `index.html` / `index.md`; several files must include that entry file), or `file`: exactly one file of any type in `files` (base64) — screenshots, charts, PDFs, recordings, data exports, archives. Images/PDF/audio/video show in the browser, other types as a download. `ag publish shot.png …` picks `file` by itself.

## Publish vs update

- First time: `publish_artifact` → keep the returned `artifact_id` and `url`, give the user the `url`.
- Changing something you (or someone) already published: `update_artifact` with that `artifact_id`. **Don't publish a second copy** — updating keeps history, diffs and comments together. If you lost the id, find it with `search` (title or content) or `list_artifacts` (filter by project or tags).
- Only a few files changed in a multi-file artifact (a daily report's `data.json`, one page of a site): `update_artifact` with `partial: true` and just those files (`ag update <id> data.json --partial`); every other file of the latest version is kept. `remove: [paths]` (`--remove path`) drops files. Without `partial`, the new version holds exactly the files you send — anything left out is gone from it.
- Always pass a short version note (`message` / `-m`) saying what changed.
- If others may publish to the same artifact, pass `expected_version` (`--expect n`) = the version you read. A `conflict:` error means someone published in between: re-read (`get_artifact`, `list_comments`), merge, retry.
- `conflict: project is archived` means the project takes no new work: ask the user before unarchiving it or publishing elsewhere.
- Lists (`list_artifacts`, `list_projects`, `list_versions`, `list_comments`) return at most 200 (versions/comments 100) items; a second reply block "More results: call again with offset N" means there are more. Big files: read them in parts (`offset`, `max_bytes`) rather than whole.
- To roll back, `restore_version` (`ag restore <id> <n>`) — it publishes the old content as a new version; `list_versions` shows the numbers.

## Review loop

A tool reply may end with a second note, `Review feedback: N items queued for agents …` (`ag` prints it on stderr). It means reviewers queued feedback you could claim: finish what you are doing, then tell the user and offer to work through it with the steps below. Don't drop the current task for it.

When checking queued feedback or asked to address feedback:
1. Check `list_dispatches` (`ag inbox`) or claim the next item via `claim_dispatch` (`ag claim [dispatch_id]`) to get a timed lease and the target threads; otherwise inspect `list_comments` with `unresolved_only: true` (`ag comments <id> --unresolved`). Each thread has `body`, `replies`, and maybe an `anchor` — `{file, quote}` for text, or `{file, region: {x, y, w, h}}` for a spot on an image file artifact (fractions 0–1 of its width/height from the top-left; `w = h = 0` is a point) — with `anchor_found` (false = the quoted text, or that image file, no longer exists in the latest version).
2. Make the changes, then `update_artifact` once with all of them.
3. For each thread you handled: `reply_comment` saying what you changed, then `resolve_comment` with the thread's first `comment_id`. Leave threads you disagree with or couldn't handle unresolved, with a reply explaining why.
4. If working from a claimed dispatch, call `complete_dispatch` (`ag done <dispatch_id> -m "..." --version <n>`) so reviewers see it completed.

## Tool ↔ CLI reference

| MCP tool | CLI |
|---|---|
| `list_entities` | `ag entities` |
| `search {query, entity?, limit?}` | `ag search <query> [--entity e] [--limit n]` |
| `list_projects {entity, tags?, match?, include_archived?, limit?, offset?}` | `ag projects <entity> [--tag t]... [--any] [--archived]` |
| `create_project {entity, name}` | `ag project create <entity> <name>` |
| `rename_project {entity, project, name}` | `ag project rename <entity> <project> <name>` |
| `archive_project` / `unarchive_project {entity, project}` | `ag project archive\|unarchive <entity> <project>` |
| `list_artifacts {entity, project?, folder?, tags?, match?, limit?, offset?}` | `ag list <entity> [--project p] [--folder f] [--tag t]... [--any] [--limit n] [--offset n]` |
| `list_folders {entity, project?}` (`path` = what `folder` takes) | `ag folders <entity> [--project p]` |
| `create_folder {entity, project?, parent?, name}` | `ag folder create <entity> <name> [--project p] [--parent f]` |
| `rename_folder {entity, project?, folder, name}` / `delete_folder {entity, project?, folder}` (deletes everything in it; restorable 30 days) | `ag folder rename <entity> <folder> <name>` / `ag folder delete <entity> <folder>` (+ `--project p`) |
| `move_artifact {artifact_id, entity?, project?, folder?, no_project?}` — access follows the new place | `ag move <artifact_id> --entity e [--project p] [--folder f]` / `--no-project` |
| Big or many files: `begin_upload {…publish fields or artifact_id (+ partial?, remove?), files: [{path, sha256, size}], idempotency_key?}` → send each `missing` file (HTTP `PUT` raw bytes to `upload_url` with the Bearer token, or `upload_file` base64) → `commit_upload {upload_id}`. Only changed contents are sent | `ag publish` / `ag update` do this by themselves over 4 MB (or `--staged`) |
| `publish_artifact {entity, title, kind, content \| files, project?, folder?, tags?, message?}` | `ag publish <file\|dir> --entity e --title t [--project p] [--folder f] [--kind k] [--tag t]... [-m msg]` |
| `update_artifact {artifact_id, content \| files, message?, expected_version?}` | `ag update <artifact_id> <file\|dir> [-m msg] [--expect n]` |
| Only some files changed (e.g. a daily report's `data.json`): `update_artifact {artifact_id, files: [changed], partial: true, remove?: [paths]}`; the rest of the latest version is kept | `ag update <artifact_id> data.json --partial [--remove path]` |
| Keep publishing while files are edited locally (`get_artifact` files carry `sha256`: send only what differs) | `ag watch <artifact_id> <file\|dir>` — one version per burst of saves; a folder is the whole artifact |
| History as a git repository (to diff or archive versions with git tools) | `ag export <artifact_id> <dir>` — one commit per version, tags `vN` |
| `list_versions {artifact_id, limit?, offset?}` | `ag versions <artifact_id>` |
| `restore_version {artifact_id, version, expected_version?}` | `ag restore <artifact_id> <version> [--expect n]` |
| `diff_versions {artifact_id, from, to?}` | `ag diff <artifact_id> <from> [to]` |
| `delete_artifact {artifact_id}` | `ag delete <artifact_id>` |
| `get_artifact {artifact_id, version?}` | `ag get <artifact_id> [--version n]` |
| `read_artifact_file {artifact_id, path, version?, offset?, max_bytes?}` — 200 KB per call by default; `truncated` + `next_offset` = more | `ag read <artifact_id> <path> [--version n] [--out file]` (`--out` writes the whole file) |
| `list_comments {artifact_id, version?, unresolved_only?, limit?, offset?}` | `ag comments <artifact_id> [--unresolved] [--version n]` |
| `add_comment {artifact_id, body, anchor?}` | `ag comment <artifact_id> <body> [--quote text \| --region x,y,w,h] [--file path]` |
| `reply_comment {comment_id, body}` | `ag reply <comment_id> <body>` |
| `resolve_comment {comment_id, resolved}` | `ag resolve <comment_id> [--reopen]` |
| `resolve_comments {artifact_id, comment_ids?, version?}` (several at once; all open if no ids) | `ag resolve <artifact_id> --all` |
| `get_comment {comment_id}` | `ag thread <comment_id>` |
| `edit_comment {comment_id, body}` / `delete_comment {comment_id}` | `ag edit-comment <comment_id> <body>` / `ag delete-comment <comment_id>` |
| `list_dispatches {entity?, project?, artifact_id?, status?, limit?}` | `ag inbox [--entity e] [--project p] [--artifact id] [--status s]` |
| `claim_dispatch {dispatch_id?, entity?, project?, artifact_id?, lease_seconds?}` | `ag claim [dispatch_id] [--entity e] [--project p] [--artifact id] [--lease sec]` |
| `complete_dispatch {dispatch_id, summary?, resolved_version?}` | `ag done <dispatch_id> [-m summary] [--version n]` |
| `set_tags {target_type, target, entity?, tags}` | `ag tags project <slug> --entity e [tag...]` / `ag tags artifact <id> [tag...]` |
| `capabilities` | `ag capabilities` |

CLI notes: `publish`/`update` take a `.md`/`.html`/`.txt` file (a page), any other single file (kind `file`), or a directory (all files, dotfiles and `node_modules` skipped). For multi-file HTML, write the files to a temp directory and publish the directory. Exit code 1 = server refused (message on stderr), 2 = wrong usage.

## Rules

- Link to another artifact in the same project by its slug (last part of its `url`): `[Q4 plan](q4-plan.md)`; the viewer opens it. Only same-project links resolve.
- Markdown artifacts support ```mermaid fenced blocks (flowcharts, sequence, gantt, …), rendered as diagrams by the server's own copy of Mermaid — prefer them over ASCII art.
- Artifacts render in a sandbox on a separate domain: self-contained HTML (inline CSS/JS, relative asset paths) works best. A page may `fetch('data.json')` (any non-HTML file of the same artifact, relative path): keep the data in its own file and update just that file with `partial`. No secrets, tokens or credentials in artifact content.
- Errors like `not_found` mean missing **or** not shared with you — don't guess other ids.
- Tags are entity-scoped; outside collaborators can only reuse existing tags.
- File paths are stored in lower case (`Img/Logo.PNG` → `img/logo.png`), so two names differing only in case are one file (a duplicate). Links in any case still work.
- Upload size is capped by the server (default 25 MB per version).
