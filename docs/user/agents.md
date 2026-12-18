# Connecting agents

Agents talk to ArtifactGate with a personal **API token** (`ag_…`). Create one under **Account settings → API tokens** (the page also shows ready-made setup snippets with your URL).

A token acts as you. Pick **read** scope for an agent that should only look, and limit it to one entity or one project if you like. Treat it like a password. **Rotate** gives a new token with the same settings and stops the old one at once (handy after a leak or when a teammate leaves); the new token shows in a dialog once, so copy it there. For CI or bots shared by a team, ask an entity admin for a **service account** token instead of using your own.

There are two ways in — use MCP when the agent supports it, the CLI otherwise. Both call the same tools and return the same JSON.

## Option 1: MCP

The MCP endpoint is `${APP_URL}/mcp` (Streamable HTTP, bearer token).

**No token at all (OAuth):** clients that support MCP sign-in (Claude Code, Cursor, VS Code, the MCP inspector, …) only need the URL, e.g. `claude mcp add --transport http artifactgate https://ag.example.com/mcp`. On first use they open your browser: sign in, check where the result is sent, pick read or read-and-write, **Connect**. The app gets a 1-hour token that renews itself while it's used (up to 30 days idle); it is listed as `MCP: <app name>` under **Account settings → API tokens**, where **Revoke** disconnects it for good.

**Quickest with a token:** with the [`ag` CLI](#option-2-the-ag-cli) installed, `ag login --url https://ag.example.com` (approve in the browser), then `ag connect claude` (or `codex`, `cursor`) writes the entry below for you, and `ag doctor claude` checks it. Or by hand:

**Claude Code**
```sh
claude mcp add --transport http artifactgate https://ag.example.com/mcp \
  --header "Authorization: Bearer ag_…"
```

**Codex** — `~/.codex/config.toml`
```toml
[mcp_servers.artifactgate]
url = "https://ag.example.com/mcp"
http_headers = { Authorization = "Bearer ag_…" }
```

**Cursor** — `~/.cursor/mcp.json`
```json
{
  "mcpServers": {
    "artifactgate": { "url": "https://ag.example.com/mcp", "headers": { "Authorization": "Bearer ag_…" } }
  }
}
```

Any other MCP client: HTTP transport, URL above, header `Authorization: Bearer ag_…`.

### Tools

| Tool | Does |
|---|---|
| `list_entities` | Entities you belong to or have content shared from |
| `search` | Find entities, projects and artifacts by title and content (`query`, optional `entity`, `limit` ≤ 50); title matches rank first, content hits carry a snippet |
| `list_projects` | Projects in an entity (filter: `tags`, `match` = `all`/`any`; archived ones only with `include_archived`; paged: `limit`, `offset`) |
| `create_project` | Create a project in an entity (you own it) |
| `rename_project` | Change a project's name (owner; slug and links stay) |
| `archive_project`, `unarchive_project` | Archive (hidden, no new artifacts or versions) or unarchive a project (owner) |
| `list_artifacts` | Artifacts in an entity, project or `folder` (same filters and paging); each carries its `folder` path |
| `list_folders` | A project's folders, or (without `project`) the folders shared with you on their own; `path` is what `folder` takes |
| `create_folder` | Folder at a project's root, or a subfolder in a top-level folder (`parent`); you own it |
| `rename_folder`, `delete_folder` | Rename (editor; link stays) or delete a folder with everything in it (owner; restorable for 30 days) |
| `move_artifact` | Into a `folder`, to a `project`'s root, or `no_project: true`; access follows the new place (owner on the artifact and on what it leaves, editor where it lands) |
| `publish_artifact` | New artifact (`content` or `files`, `kind` = `html`/`markdown`, or `file` with exactly one file of any type in `files`, usually base64; optional `project`, `folder`, `tags`, `message`). Unknown project names and missing folders are created. `folder` = `"reports"` or `"reports/2026"` in the project, or a folder's slug without `project`. |
| `update_artifact` | New version of an existing artifact (optional `expected_version`: refused with `conflict` if someone published in between). `partial: true` keeps the files you don't send (send only `data.json`, say); `remove` drops paths. `begin_upload` with `artifact_id` takes the same two fields |
| `begin_upload` | Staged upload for big or many files: declare `files: [{path, sha256, size}]` plus the `publish_artifact` fields (or `artifact_id` for a new version) and an optional `idempotency_key`. Returns `upload_id`, `upload_url` and `missing` (only contents the server doesn't have yet) |
| `upload_file` | One missing file of a staged upload as base64, for clients that can't `PUT` the raw bytes to `upload_url` (`Authorization: Bearer <token>`) |
| `commit_upload` | Publishes the staged upload (same result as `publish_artifact` / `update_artifact`); repeating it returns the first result |
| `list_versions` | Every version, newest first (number, date, author, message, file count; paged) |
| `restore_version` | Make an old version current again — published as a new version "Restored from vN" (editor) |
| `diff_versions` | What changed between two versions (`from`, `to` = latest by default): per file added/removed/changed/renamed, unified diff for text (capped at 200 KB in total), sizes and short hashes for binaries |
| `delete_artifact` | Delete an artifact (owner); restorable from the entity's Deleted list for 30 days |
| `get_artifact` | Metadata, file list (path, type, size, sha256), pending dispatch count and entry text of a version (text entries only, cut at 200 KB: `entry_truncated`) |
| `read_artifact_file` | One file of a version (text as utf8, others base64): at most `max_bytes` (default 200 KB) from `offset`; `truncated` + `next_offset` when there is more |
| `set_tags` | Replace tags on a project or artifact |
| `list_comments` | Review threads with replies, pinned quotes or image regions, resolved state and dispatch status (paged) |
| `add_comment`, `reply_comment`, `resolve_comment` | Comment, reply, resolve/reopen |
| `resolve_comments` | Resolve several threads at once (given ids, or every open one; at most 500) |
| `get_comment` | One thread, from any comment id in it |
| `edit_comment`, `delete_comment` | Change or delete your own comment (owners may delete any) |
| `list_dispatches` | Pending/historical feedback queued by reviewers (optional `entity`, `project`, `artifact_id`, `status`) |
| `claim_dispatch` | Atomically claim a dispatch with a timed lease (`60–3600`s) and load its threads (FIFO when `dispatch_id` omitted) |
| `complete_dispatch` | Mark a dispatch completed (optional `summary` and `resolved_version`) |
| `capabilities` | Upload limit, artifact kinds, rate limits, enabled features (`tools`: e.g. `paged_lists`, `partial_reads`, `staged_upload`) and your token's scope |

When reviewers have queued feedback that this agent could claim (editor or owner, write token), every other tool's reply ends with a short second note — `Review feedback: 2 items queued for agents (oldest queued 3 h ago) …` — so the agent notices it without polling. The result itself stays the first block; `ag` prints the note on stderr. Checked at most every 30 s per user.

Presence: every successful tool call that names an artifact shows the agent in that artifact's viewer for 15 minutes, under the **token's name** — so name tokens after the agent ("Claude Code (laptop)"); OAuth sign-ins appear as their app's name.

Git export (no MCP tool: it is a byte stream): `GET /api/artifacts/<artifact_id>/git-export` with the same `Authorization: Bearer ag_…` token returns the history as a `git fast-import` stream (`git init -b main && git fast-import --done < stream`); `ag export` does exactly that.

## Option 2: the `ag` CLI

For agents (or scripts, CI) that can't use MCP. One file, no dependencies, Node 18+.

[Download `ag.mjs`](../../cli/ag.mjs) (no sign-in needed, so `curl -O` works too), then:

```sh
mv ~/Downloads/ag.mjs ~/.local/bin/ag && chmod +x ~/.local/bin/ag   # any folder on your PATH
ag login --url https://ag.example.com   # opens the browser: approve, and the CLI saves a token (90 days)
ag entities
```

`ag login` keeps the token in `~/.config/artifactgate/config.json` (mode 600), or in the OS keychain with `--keychain`. Several servers or accounts: `ag login --profile work --url …`, then `--profile work` (or `AG_PROFILE=work`). For CI and scripts, set `AG_URL` and `AG_TOKEN` instead (a service-account token).

Full reference: [`ag` CLI](cli.md).

Updating: `ag` and `SKILL.md` each carry a version (the date they last changed). `ag version` (or `ag doctor`) tells you when the server has a newer `ag`; download it again the same way. An agent with the skill checks its own version against the server's (`capabilities` → `clients`) and tells you when a newer skill is available.

## The agent skill

The skill teaches an agent when to publish, to update instead of re-publishing, and how to run the review loop — over MCP, or with `ag` when MCP isn't there. Two downloads, neither needs a sign-in:

- [`artifactgate.skill`](../../skills/artifactgate): the package. A zip holding `artifactgate/SKILL.md` and `artifactgate/scripts/ag.mjs` (the CLI, so the agent has it even when `ag` isn't installed).
- [`SKILL.md`](../../skills/artifactgate/SKILL.md): the skill on its own.

| Agent | Install |
|---|---|
| Claude apps (claude.ai, desktop) | Upload `artifactgate.skill` under Settings → Capabilities → Skills |
| Claude Code | `unzip artifactgate.skill -d ~/.claude/skills` (all projects) or `-d .claude/skills` (one repo) |
| Codex | `unzip artifactgate.skill -d ~/.codex/skills` |
| Others | Any skills folder the agent reads, or paste `SKILL.md` into its instructions file (`AGENTS.md`, `.cursor/rules/…`) |

**Skills over MCP.** The MCP server also serves the skill itself (the MCP Skills extension, `skill://artifactgate/SKILL.md`, with the same two files as the package). An agent that supports the extension loads the skill from the server once you've connected it, so you don't need the download and the skill always matches the server's version. At the time of writing, Claude Code (`/artifactgate:artifactgate`, asks you to approve each version), Claude connectors and VS Code Copilot support it, all in beta. Agents that don't support it see nothing new: use the downloads above. The extension is still a beta standard, so this may change.

## Review loop

1. The agent publishes; you open the link and comment (select text to pin a comment to it).
2. Click **Send to agent** (or **Send open to agent**), or ask the agent: *"check your feedback inbox / address open comments on that artifact"*.
3. The agent inspects `list_dispatches` (or claims one via `claim_dispatch`), publishes one new version with the changes, replies to and resolves each handled thread, and marks the dispatch done with `complete_dispatch`.
4. Open **Diff** to see what changed.
