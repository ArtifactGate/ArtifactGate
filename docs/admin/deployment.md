# Deployment

ArtifactGate is one Node process (Next.js) plus a database and a folder of files. It runs on any host.

## Docker (recommended)

The image `ghcr.io/marvello/artifactgate` (tags `latest`, `sha-<commit>`; a private package while the repo is private: `docker login ghcr.io` with a token that can read packages, or let compose build it from the repo with `docker compose build`) runs on amd64 and arm64, as a non-root user, with everything it needs inside (built-in guides, CLI and skill downloads, Mermaid). Data lives in `/data` (SQLite database + files) unless you point it elsewhere.

```sh
cp .env.example .env      # set APP_URL, CONTENT_DOMAIN, sign-in settings, and APP_SECRET=$(openssl rand -base64 48)
docker compose up -d      # SQLite, data in the "data" volume, app on 127.0.0.1:3000
```

Postgres instead: set `POSTGRES_PASSWORD` in `.env`, then `docker compose -f docker-compose.yml -f docker-compose.postgres.yml up -d`.

The admin CLI is inside the image: `docker compose exec app node admin.mjs create-admin --email you@example.com` (same commands as [`pnpm admin`](admin-cli.md)).

The repo's GitHub Actions workflow (`.github/workflows/ci.yml`) tests every push and publishes the image from `main`.

## Without Docker

Node 26 LTS and pnpm 9, from the repo root:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm start            # listens on $PORT (default 3000)
```

Run it from the repo root: the app reads `docs/`, `cli/`, `skills/` and the Mermaid bundle from there. (`.next/standalone/server.js` alone is only for images: it lacks static files and those folders unless you copy them in as the Dockerfile does.)

## Health checks

- `GET /healthz`: the process answers (liveness).
- `GET /readyz`: the database answers and storage takes a write; 503 with the failing check otherwise (readiness).

Both work on any host name (probes call by IP) and need no sign-in. The image's Docker `HEALTHCHECK` uses `/healthz`.

## Rate limits

Fixed limits, kept in memory (one replica):

| What | Limit |
|---|---|
| Bad API tokens per client IP | 20 / minute; after that **every** request from that IP gets 429 (valid tokens too) until the oldest failure is a minute old |
| MCP / CLI calls per API token | 120 / minute |
| Publish attempts (new artifacts + versions, failed ones included) per user | 30 / minute (agents get a `rate_limited` tool error) |
| SSO sign-in starts per client IP | 20 / minute |
| Password sign-in | 5 wrong passwords per email (and per IP) → 15-minute lock |
| Forgot password | 3 / hour per email, 10 / hour per IP |

Per-IP limits only apply when `CLIENT_IP_HEADER` is set ([Configuration](configuration.md)).

Migrations run on startup. Put a reverse proxy with TLS in front (Caddy, nginx, Traefik), forwarding **both** the app host and the wildcard content host to the app.

## Content domain

Artifacts are untrusted HTML written by agents, so they never run on the app's own address. Each version is served from its own subdomain of `CONTENT_DOMAIN` — `https://v-<versionId>.<CONTENT_DOMAIN>/t/<token>/…` — inside a sandboxed frame, with a short-lived link token instead of cookies.

- **Production:** use a separate domain you control (e.g. `CONTENT_DOMAIN=usercontent.example.net`, not a subdomain of the app), with a **wildcard DNS record and wildcard TLS certificate** for `*.usercontent.example.net` pointing at the same server. Best is a different registrable domain from the app's (`example.net` vs `example.com`), not just a different subdomain: content can then never set cookies the app would see. This matters most for PDF file artifacts, which browsers only display outside the sandbox.
- **Local dev:** the default `CONTENT_DOMAIN=content.localhost` works in Chrome and Firefox (they resolve `*.localhost` automatically). Safari doesn't — use Chrome, or set `CONTENT_DOMAIN` to a name that resolves to 127.0.0.1 with wildcards (e.g. `127-0-0-1.nip.io`).

## Database

- **SQLite** (`DB_DIALECT=sqlite`, `DATABASE_URL=file:./data/artifactgate.db`): fine for a team on one host.
- **Postgres** (`DB_DIALECT=postgres`, `DATABASE_URL=postgres://user:pass@host:5432/db`).

## Background jobs

Run inside the app process, so run **one replica**:
- Daily cleanup: purges artifacts deleted more than 30 days ago, files nothing references, and audit events older than `AUDIT_RETENTION_DAYS`. By hand: `pnpm admin gc`.
- Google group sync every `GROUP_SYNC_INTERVAL` minutes, if configured. By hand: `pnpm admin group-sync`.

## Built-in guides

On first start ArtifactGate publishes its own documentation into a built-in entity **ArtifactGate** (slug `artifactgate`, or `artifactgate-docs` if that's taken), owned by a system user "ArtifactGate" (`docs@artifactgate.invalid`, which can't sign in):

- **How to use** project → **User guide** (from `docs/user/`). Every user can read it: existing users when it's created, new users when their account is created. It appears under **Library → Shared with me**.
- **Admin guide** project → **Admin guide** (from `docs/admin/`). Not shared: only instance admins see it.

On every start the guides are compared with `docs/`; if anything changed (including `APP_URL`, which appears in the download links), a new version is published, so edits made in the app are replaced by the repo version (history is kept). Delete a guide and it is never recreated; remove someone's access to "How to use" and it isn't re-added. `pnpm admin seed-docs` runs the check by hand. Without a `docs/` folder nothing is published.

The User guide links to `/downloads/ag.mjs` and `/downloads/SKILL.md` (signed-in users only), so people without repo access can install the CLI and the agent skill.

The app reads `docs/`, `cli/ag.mjs`, `skills/artifactgate/SKILL.md` and `node_modules/mermaid/dist/mermaid.min.js` from its working folder: a container image must include them.

## Backups

Back up together:
- the database,
- `STORAGE_PATH` (artifact files, content-addressed — safe to copy while running),
- your secrets: `APP_SECRET` (stored login-provider secrets are encrypted with it) and `PASSWORD_PEPPER` (without it no password can be checked).

How: [Backup and restore](backup.md).

## Checklist

- [ ] `APP_URL` is the public https URL; `CONTENT_DOMAIN` is a separate domain with wildcard DNS + TLS.
- [ ] `APP_SECRET` (and `PASSWORD_PEPPER` if used) are random 32+ bytes, stored outside the repo, backed up.
- [ ] A sign-in provider or password login is configured, and a first admin exists.
- [ ] `CLIENT_IP_HEADER` matches your proxy, or is unset.
- [ ] Mail configured, or you're fine copying invite links by hand.
- [ ] Backups of database + `STORAGE_PATH` scheduled.
- [ ] Your orchestrator probes `/readyz` (readiness) and `/healthz` (liveness).
