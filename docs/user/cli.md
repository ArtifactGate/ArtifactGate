# `ag` CLI reference

`cli/ag.mjs` is a command line for agents that can't use MCP. It calls the same tools as MCP (`POST ${AG_URL}/mcp`), with the same API token and permissions. One file, no dependencies, Node 18+. Install: [Connecting agents](agents.md#option-2-the-ag-cli).

## Connection

First match wins:
1. `--url` / `--token` flags
2. `--profile <name>`
3. `AG_URL` / `AG_TOKEN` environment variables
4. the profile named by `AG_PROFILE`, else the default profile, in `~/.config/artifactgate/config.json` (`$XDG_CONFIG_HOME` respected)

`ag login` writes that file (mode 600): `{ "default": "…", "profiles": { "<name>": { "url": "…", "token": "ag_…" } } }`. With `--keychain` the token goes to the OS credential store instead (macOS Keychain via `security -i`, Linux via `secret-tool`/libsecret; the token goes in on stdin, never as an argument, and macOS reads it back to confirm the write) and the profile only says `"keychain": true`. The old single `{ "url", "token" }` file still works as profile `default`. Copies of `ag` older than `ag login` can't read the new format: download the current `ag.mjs` everywhere you use that file.

The token is never printed. Prefer a profile or the env var over `--token` (flags show up in shell history and process lists).

## Sign-in and setup

| Command | Does |
|---|---|
| `ag login [--url u] [--profile p] [--scope read\|write] [--keychain] [--no-browser]` | Opens `<url>/cli/login` in the browser; once you approve, the server sends a one-time code back to `ag` on `127.0.0.1` (loopback + PKCE: a code seen anywhere else is useless) and `ag` trades it for a personal API token named `ag CLI (<hostname>)`, valid 90 days. `--scope read` asks for a read-only token: the approval page then offers only read access (default `write`; you can still narrow it to read there). The terminal prints a code like `3F9A-07C2`: approve only if the page shows the same one. `--url` is needed the first time (https; http only for localhost). `--no-browser`: just print the link |
| `ag logout [--profile p]` | Forgets the profile's token (and keychain entry). The token itself keeps working until it expires: revoke it in **Account settings → API tokens** |
| `ag profiles` | Saved profiles: name, URL, default, where the token is |
| `ag connect <claude\|codex\|cursor> [--profile p] [--print]` | Registers ArtifactGate as MCP server `artifactgate` with the current connection: `claude mcp add-json --scope user …`, `[mcp_servers.artifactgate]` in `~/.codex/config.toml` (`$CODEX_HOME` respected), or `mcpServers.artifactgate` in `~/.cursor/mcp.json`. Replaces an older entry, leaves everything else alone, writes the files mode 600. `--print` shows what it would add (including the token) and writes nothing. For Claude the entry goes to `claude mcp add-json … -` on stdin, never as an argument other users could see in the process list (a Claude Code too old to read stdin fails: update it or use `--print`; on Windows `--print` is required). `--print` shows the token in the command it prints |
| `ag doctor [claude\|codex\|cursor] [--profile p]` | Checks the connection (config, `/healthz`, the token via `capabilities`), that this `ag` is not older than the server's, and, with an agent, that its `artifactgate` entry points at this server. JSON `{ok, checks}`; exit 1 if any check fails |
| `ag version [--profile p]` | This copy's version (a date, e.g. `2026-11-24`) and the latest the server offers: `{version, latest, update_available, download}`. Works offline (`latest: null`) |

## Commands

| Command | MCP tool |
|---|---|
| `ag entities` | `list_entities` |
| `ag search <query> [--entity e] [--limit n]` | `search` |
| `ag projects <entity> [--tag t]... [--any] [--archived] [--limit n] [--offset n]` | `list_projects` |
| `ag project create <entity> <name>` | `create_project` |
| `ag project rename <entity> <project> <name>` | `rename_project` |
| `ag project archive\|unarchive <entity> <project>` | `archive_project` / `unarchive_project` |
| `ag folders <entity> [--project p] [--limit n] [--offset n]` | `list_folders` (without `--project`: folders shared with you on their own) |
| `ag folder create <entity> <name> [--project p] [--parent f]` | `create_folder` (two levels at most; you own it) |
| `ag folder rename <entity> <folder> <name> [--project p]` | `rename_folder` |
| `ag folder delete <entity> <folder> [--project p]` | `delete_folder`: the folder with everything in it, restorable for 30 days. `<folder>` is a path inside `--project` (`reports/2026`), or the folder's slug without it |
| `ag list <entity> [--project p] [--folder f] [--tag t]... [--any] [--limit n] [--offset n]` | `list_artifacts` |
| `ag move <artifact_id> --entity e [--project p] [--folder f]` / `ag move <artifact_id> --no-project` | `move_artifact`: access follows the new place |
| `ag publish <file\|dir> --entity e --title t [--project p] [--folder f] [--kind html\|markdown\|file] [--tag t]... [-m msg] [--staged]` | `publish_artifact`; over 4 MB or with `--staged`: `begin_upload` → `PUT` → `commit_upload` |
| `ag update <artifact_id> <file\|dir> [-m msg] [--expect n] [--staged]` | `update_artifact` (staged like publish: only changed files are sent) |
| `ag update <artifact_id> [file\|dir] --partial [--remove path]…` | `update_artifact` with `partial`: the files given replace or add paths (a single file keeps its own name), `--remove` drops paths, everything else in the latest version is kept |
| `ag export <artifact_id> <dir>` | The artifact's history as a git repository in a new folder: one commit per version on `main` (author = who published it, date, version note, an `ArtifactGate-Version: N` trailer), tags `v1`, `v2`, …, the latest version checked out. Authors have no email address in the export. Read tokens work. Needs `git` 2.28+ |
| `ag watch <artifact_id> <file\|dir> [-m msg] [--interval ms] [--quiet ms]` | Linked local files: keeps the artifact in step with what's on disk. Each burst of saves becomes one version once nothing has changed for `--quiet` ms (default 1000), with only the files whose content changed (`update_artifact` with `partial`). A directory is the whole artifact (files you delete are removed, and it starts by making the artifact match the folder); a single file manages only that path. Prints one JSON line per version; Ctrl-C stops it |
| `ag versions <artifact_id> [--limit n] [--offset n]` | `list_versions` |
| `ag restore <artifact_id> <version> [--expect n]` | `restore_version` |
| `ag diff <artifact_id> <from> [to]` | `diff_versions` |
| `ag delete <artifact_id>` | `delete_artifact` |
| `ag get <artifact_id> [--version n]` | `get_artifact` |
| `ag read <artifact_id> <path> [--version n] [--offset n] [--max-bytes n] [--out file]` (200 KB per call; `--out` writes the whole file) | `read_artifact_file` |
| `ag comments <artifact_id> [--unresolved] [--version n] [--limit n] [--offset n]` | `list_comments` |
| `ag comment <artifact_id> <body> [--quote text \| --region x,y,w,h] [--file path] [--version n]` | `add_comment` (`--region`: fractions 0–1 of an image, `w,h = 0,0` = a point) |
| `ag reply <comment_id> <body>` | `reply_comment` |
| `ag resolve <comment_id> [--reopen]` | `resolve_comment` |
| `ag resolve <artifact_id> --all [--version n]` | `resolve_comments` (every open thread, at most 500) |
| `ag thread <comment_id>` | `get_comment` |
| `ag edit-comment <comment_id> <body>` | `edit_comment` |
| `ag delete-comment <comment_id>` | `delete_comment` |
| `ag inbox [--entity e] [--project p] [--artifact id] [--status s] [--limit n]` | `list_dispatches` |
| `ag claim [dispatch_id] [--entity e] [--project p] [--artifact id] [--lease sec]` | `claim_dispatch` |
| `ag done <dispatch_id> [-m summary] [--version n]` | `complete_dispatch` |
| `ag tags project <slug> --entity e [tag...]` | `set_tags` |
| `ag tags artifact <artifact_id> [tag...]` | `set_tags` |
| `ag capabilities` | `capabilities` |
| `ag tools` | raw MCP tool list with input schemas |
| `ag help` | usage |

`--tag` repeats; tags must all match unless `--any`. `ag tags … ` with no tags clears them.

## Publishing files

- **A file** `.md`/`.markdown` becomes a Markdown page (`index.md`), `.html`/`.htm`/`.txt` an HTML page (`index.html`); these must be UTF-8 text. **Any other file** (image, PDF, video, archive, …) becomes a `file` artifact under its own name, byte for byte. `--kind file` keeps a `.txt`/`.html` as a file instead of a page.
- Symlinks inside a directory are never followed (they're reported on stderr).
- **A directory** is sent whole, paths relative to it. It needs `index.html` (HTML) or `index.md` (Markdown); the kind is guessed from which exists, or set it with `--kind`. Dotfiles and `node_modules` are skipped. Every file is sent base64, so bytes are stored exactly.
- One version can be at most `MAX_UPLOAD_BYTES` (default 25 MB).

## Output and exit codes

- Success: the tool's JSON on stdout, exit **0**. `read --out` writes the raw file and prints a short summary.
- Server or tool refusal (bad token, `not_found`, `forbidden`, `invalid_input`, network): message on stderr, exit **1**. Redirects are not followed: point `AG_URL` at the final https URL. Each request gives up after 120 s (`--timeout <seconds>` or `AG_TIMEOUT`), so a stalled server never hangs an agent's shell.
- Wrong usage (unknown command, missing argument): message on stderr, exit **2**.

`not_found` means missing **or** not shared with you.

## Examples

```sh
ag publish plan.md --entity acme --project roadmap --title "Q4 plan" --tag planning -m "first draft"
ag inbox --entity acme
ag claim <dispatch_id>
ag update 8f3c…  plan.md -m "address review"
ag update 8f3c…  data.json --partial -m "data for 24 Nov"   # daily report: only the data changes
ag watch 8f3c…  ./report                                   # republish on every save (Ctrl-C to stop)
ag export 8f3c…  ./report-history                           # git log, git diff v1 v3, …
ag comments 8f3c… --unresolved
ag reply <comment_id> "Done: moved the budget table up"
ag resolve <comment_id>
ag done <dispatch_id> -m "Addressed budget placement" --version 2
ag read 8f3c… logo.png --out logo.png
```
