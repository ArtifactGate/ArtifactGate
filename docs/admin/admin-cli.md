# Admin CLI

`pnpm admin <command>` runs on the server, with the same environment as the app. It acts as the system (no permission checks), so it's only for whoever has a shell on the server. It is never reachable over HTTP.

| Command | Does |
|---|---|
| `migrate` | Apply database migrations (the app also does this on startup). |
| `create-admin --email <e> [--name <n>]` | Create (or promote) an instance admin. Their first verified sign-in with that email binds to the account. |
| `create-entity --slug <s> --name <n> --admin-email <e>` | Create an entity with a first admin (created if needed). |
| `create-token --email <e> --name <n> [--scope read\|write] [--entity <slug>]` | Mint an API token for an existing user. Printed once. Default scope `write`. |
| `gc` | Purge artifacts and folders deleted more than 30 days ago, unreferenced files, and expired audit events (normally daily). |
| `seed-docs` | Publish the built-in User and Admin guides, or a new version if `docs/` changed (normally at startup). See [Deployment](deployment.md#built-in-guides). |
| `group-sync` | Resolve every Google group grant now. Exit 1 if any failed. Needs [Google groups](google-groups.md) configured. |
| `check [--fast]` | Every stored file every version uses is present and (unless `--fast`) unchanged. Lists what's missing or corrupt and which versions use it; exit 1 if anything is. |
| `support-bundle` | JSON for a bug report: versions, which features are configured (yes/no), migrations, counts, a quick check. No secrets, names, emails or content. |
| `backup --out <dir>` | Database + stored files + `manifest.json` into a new folder. Safe while the app runs. See [Backup and restore](backup.md). |
| `restore --from <dir> [--force]` | Restore a backup with the app stopped; `--force` replaces existing data. Runs `check` afterwards. |

Example first-time setup: [Install](install.md).
