# Deployment

ArtifactGate is one Node process (Next.js) plus a database and a folder of files. It runs on any host. A Docker image and Kubernetes manifests are planned; until then:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm start            # listens on $PORT (default 3000)
```

Migrations run on startup. Put a reverse proxy with TLS in front (Caddy, nginx, Traefik), forwarding **both** the app host and the wildcard content host to the app.

## Content domain

Artifacts are untrusted HTML written by agents, so they never run on the app's own address. Each version is served from its own subdomain of `CONTENT_DOMAIN` — `https://v-<versionId>.<CONTENT_DOMAIN>/t/<token>/…` — inside a sandboxed frame, with a short-lived link token instead of cookies.

- **Production:** use a separate domain you control (e.g. `CONTENT_DOMAIN=usercontent.example.net`, not a subdomain of the app), with a **wildcard DNS record and wildcard TLS certificate** for `*.usercontent.example.net` pointing at the same server.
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

## Checklist

- [ ] `APP_URL` is the public https URL; `CONTENT_DOMAIN` is a separate domain with wildcard DNS + TLS.
- [ ] `APP_SECRET` (and `PASSWORD_PEPPER` if used) are random 32+ bytes, stored outside the repo, backed up.
- [ ] A sign-in provider or password login is configured, and a first admin exists.
- [ ] `CLIENT_IP_HEADER` matches your proxy, or is unset.
- [ ] Mail configured, or you're fine copying invite links by hand.
- [ ] Backups of database + `STORAGE_PATH` scheduled.
