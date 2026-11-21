# `ag` CLI reference

`cli/ag.mjs` is a command line for agents that can't use MCP. It calls the same tools as MCP (`POST ${AG_URL}/mcp`), with the same API token and permissions. One file, no dependencies, Node 18+. Install: [Connecting agents](agents.md#option-2-the-ag-cli).

## Connection

First match wins:
1. `--url` / `--token` flags
2. `AG_URL` / `AG_TOKEN` environment variables
3. `~/.config/artifactgate/config.json` (`$XDG_CONFIG_HOME` respected): `{ "url": "…", "token": "ag_…" }`

The token is never printed. Prefer the env var or config file over `--token` (flags show up in shell history and process lists).

## Commands

| Command | MCP tool |
|---|---|
| `ag entities` | `list_entities` |
| `ag search <query> [--entity e] [--limit n]` | `search` |
| `ag projects <entity> [--tag t]... [--any] [--archived]` | `list_projects` |
| `ag project create <entity> <name>` | `create_project` |
| `ag project rename <entity> <project> <name>` | `rename_project` |
| `ag project archive\|unarchive <entity> <project>` | `archive_project` / `unarchive_project` |
| `ag list <entity> [--project p] [--tag t]... [--any]` | `list_artifacts` |
| `ag publish <file\|dir> --entity e --title t [--project p] [--kind html\|markdown\|file] [--tag t]... [-m msg]` | `publish_artifact` |
| `ag update <artifact_id> <file\|dir> [-m msg] [--expect n]` | `update_artifact` |
| `ag versions <artifact_id>` | `list_versions` |
| `ag restore <artifact_id> <version> [--expect n]` | `restore_version` |
| `ag diff <artifact_id> <from> [to]` | `diff_versions` |
| `ag delete <artifact_id>` | `delete_artifact` |
| `ag get <artifact_id> [--version n]` | `get_artifact` |
| `ag read <artifact_id> <path> [--version n] [--out file]` | `read_artifact_file` |
| `ag comments <artifact_id> [--unresolved] [--version n]` | `list_comments` |
| `ag comment <artifact_id> <body> [--quote text \| --region x,y,w,h] [--file path] [--version n]` | `add_comment` (`--region`: fractions 0–1 of an image, `w,h = 0,0` = a point) |
| `ag reply <comment_id> <body>` | `reply_comment` |
| `ag resolve <comment_id> [--reopen]` | `resolve_comment` |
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
- Server or tool refusal (bad token, `not_found`, `forbidden`, `invalid_input`, network): message on stderr, exit **1**. Redirects are not followed: point `AG_URL` at the final https URL.
- Wrong usage (unknown command, missing argument): message on stderr, exit **2**.

`not_found` means missing **or** not shared with you.

## Examples

```sh
ag publish plan.md --entity acme --project roadmap --title "Q4 plan" --tag planning -m "first draft"
ag inbox --entity acme
ag claim <dispatch_id>
ag update 8f3c…  plan.md -m "address review"
ag comments 8f3c… --unresolved
ag reply <comment_id> "Done: moved the budget table up"
ag resolve <comment_id>
ag done <dispatch_id> -m "Addressed budget placement" --version 2
ag read 8f3c… logo.png --out logo.png
```
