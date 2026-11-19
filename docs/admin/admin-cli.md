# Admin CLI

`pnpm admin <command>` runs on the server, with the same environment as the app. It acts as the system (no permission checks), so it's only for whoever has a shell on the server. It is never reachable over HTTP.

| Command | Does |
|---|---|
| `migrate` | Apply database migrations (the app also does this on startup). |
| `create-admin --email <e> [--name <n>]` | Create (or promote) an instance admin. Their first verified sign-in with that email binds to the account. |
| `create-entity --slug <s> --name <n> --admin-email <e>` | Create an entity with a first admin (created if needed). |
| `create-token --email <e> --name <n> [--scope read\|write] [--entity <slug>]` | Mint an API token for an existing user. Printed once. Default scope `write`. |
| `gc` | Purge artifacts deleted more than 30 days ago, unreferenced files, and expired audit events (normally daily). |
| `seed-docs` | Publish the built-in User and Admin guides, or a new version if `docs/` changed (normally at startup). See [Deployment](deployment.md#built-in-guides). |
| `group-sync` | Resolve every Google group grant now. Exit 1 if any failed. Needs [Google groups](google-groups.md) configured. |

Example first-time setup: [Install](install.md).
