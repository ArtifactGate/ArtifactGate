# Development

Stack: Next.js (App Router) + TypeScript, Tailwind v4 + shadcn/ui, Kysely on Postgres, MySQL/MariaDB **and** SQLite, local content-addressed file store, `@modelcontextprotocol/sdk` at `/mcp`, Vitest. Contributor rules live in [`CLAUDE.md`](../CLAUDE.md).

Node 26 LTS (`.nvmrc`), pnpm 12 (pinned by `packageManager`; settings live in `pnpm-workspace.yaml`).

```sh
pnpm dev                                          # http://localhost:3000
pnpm test                                         # full suite on SQLite
docker compose -f deploy/compose/docker-compose.dev.yml up -d
pnpm test:pg                                      # same suite on Postgres (port 55432)
pnpm test:mysql                                   # same suite on MySQL/MariaDB (127.0.0.1:3306; user artifactgate may create t_… databases)
pnpm typecheck && pnpm lint
pnpm build && pnpm e2e                            # Playwright smoke in Chromium (first time: pnpm exec playwright install chromium)
```

Every database change must pass both suites.

`pnpm e2e` (`e2e/smoke.spec.ts`, `playwright.config.ts`) starts `scripts/e2e-server.mts`: a stub OIDC provider on :4100, a fresh SQLite instance seeded through the admin CLI (admin, entity `acme`, API token), and the built app on :3100. It publishes over MCP, signs in through the browser, views the artifact in its sandboxed `v-<id>.content.localhost` frame, comments, follows a link to a sibling artifact, and checks that the main pages fit a 375 px phone screen. CI runs it after the build.

## Local sign-in with the stub provider

```sh
pnpm tsx tests/helpers/stub-idp.ts --serve      # :4000, signs in as dev@example.com (STUB_PORT, STUB_EMAIL)
```

In `.env` (any client id/secret is accepted):

```sh
OIDC_ISSUER=http://localhost:4000
OIDC_CLIENT_ID=dev
OIDC_CLIENT_SECRET=dev
BOOTSTRAP_ADMIN_EMAIL=dev@example.com
```

It approves every login: dev and tests only.

## Unstyled pages in dev

In `pnpm dev`, CSS file names aren't content-hashed and Chrome can keep serving an old stylesheet after changes. Hard-reload (Cmd+Shift+R), or preview with `pnpm build && pnpm start`.

## Repo layout

| Path | What |
|---|---|
| `src/` | The app: `domain/` (logic), `auth/`, `mcp/`, `content/` (artifact host), `web/` + `app/` (UI), `jobs/`, `db/` |
| `scripts/admin.mts` | `pnpm admin` |
| `cli/ag.mjs` | `ag` CLI for agents without MCP |
| `skills/artifactgate/` | Agent skill |
| `tests/` | Vitest suites: `tests/<layer>/` mirrors `src/<layer>/`, repo-wide checks at the top, fakes in `helpers/` |
| `docs/` | These guides; `docs/specs/` holds design specs and phase plans |
