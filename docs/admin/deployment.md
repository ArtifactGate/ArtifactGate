# Deployment

ArtifactGate is one Node process (Next.js) plus a database and a folder of files. It runs on any host.

## Docker (recommended)

The image `ghcr.io/artifactgate/artifactgate` (tags `latest`, `sha-<commit>`; a private package while the repo is private: `docker login ghcr.io` with a token that can read packages, or let compose build it from the repo with `docker compose build`) runs on amd64 and arm64, as a non-root user, with everything it needs inside (built-in guides, CLI and skill downloads, Mermaid). Data lives in `/data` (SQLite database + files) unless you point it elsewhere.

```sh
cp .env.example .env      # set APP_URL, CONTENT_DOMAIN, sign-in settings, and APP_SECRET=$(openssl rand -base64 48)
docker compose up -d      # SQLite, data in the "data" volume, app on 127.0.0.1:3000
```

Postgres instead: set `POSTGRES_PASSWORD` in `.env`, then `docker compose -f docker-compose.yml -f deploy/compose/docker-compose.postgres.yml up -d`.

The admin CLI is inside the image: `docker compose exec app node admin.mjs create-admin --email you@example.com` (same commands as [`pnpm admin`](admin-cli.md)).

The repo's CI (Woodpecker, `.woodpecker/`) tests every push and publishes the image from `main`. Each image carries an SPDX **SBOM** (every package inside, per platform) and **SLSA provenance** (which commit and workflow built it), stored with it in the registry:

```sh
docker buildx imagetools inspect ghcr.io/artifactgate/artifactgate:latest --format '{{ json .SBOM }}'        # packages
docker buildx imagetools inspect ghcr.io/artifactgate/artifactgate:latest --format '{{ json .Provenance }}'  # source commit, builder
```

## Kubernetes (Helm)

A chart lives in the repo at `deploy/helm/artifactgate` (made for a homelab k3s; any cluster works). It runs one replica by default (with `Recreate` updates) — or several with `replicaCount` (see [Several replicas](#several-replicas)) — as the image's non-root user, with `/readyz` / `/healthz` probes, a kept data volume for SQLite and local files, and one Ingress for the app host and the wildcard content host.

```yaml
# my-values.yaml
appUrl: https://ag.example.com
contentDomain: usercontent.example.net
image: { tag: sha-1a2b3c4 }                   # pin a published tag; upgrade = change it + helm upgrade
imagePullSecrets: [{ name: ghcr-pull }]       # while the GHCR package is private
secret:
  values:
    APP_SECRET: "<openssl rand -base64 48>"   # or secret.existingSecret: a Secret you manage, same keys
env:
  OIDC_ISSUER: https://accounts.google.com
  OIDC_CLIENT_ID: "…"
ingress:
  annotations: { cert-manager.io/cluster-issuer: letsencrypt-dns }   # the *.content host needs DNS-01
```

```sh
helm install ag deploy/helm/artifactgate -n artifactgate --create-namespace -f my-values.yaml
kubectl -n artifactgate exec deploy/ag -- node admin.mjs create-admin --email you@example.com
```

- **Postgres and S3:** `database.dialect: postgres` with `DATABASE_URL` in the secret; `storage.driver: s3` with `storage.s3.*` and `S3_SECRET_ACCESS_KEY` in the secret. With both, set `persistence.enabled: false`: nothing is kept on the pod.
- **Secrets** go in as environment variables from one Secret: `APP_SECRET` (required), `DATABASE_URL`, `S3_SECRET_ACCESS_KEY`, and any other variable marked **secret** in [Configuration](configuration.md) (`PASSWORD_PEPPER`, `OIDC_CLIENT_SECRET`, `SMTP_URL`, `GOOGLE_SERVICE_ACCOUNT_JSON`, …). Every other setting from [Configuration](configuration.md) goes under `env`.
- **TLS:** two certificates: the app host and `*.<contentDomain>` (a wildcard, so cert-manager needs a DNS-01 solver). Names: `ingress.tls.appSecretName`, `ingress.tls.contentSecretName`.
- **Image updates:** with the default tag `latest` the chart pulls on every pod start (`Always`), but `helm upgrade` alone doesn't restart anything; pin `image.tag: sha-<commit>` (CI publishes one per `main` commit) and change it to upgrade. `helm rollback` after an upgrade that ran migrations starts an older app on a newer schema: restore a backup instead.
- **Client IPs:** set `CLIENT_IP_HEADER` (under `env`) only when the ingress controller sees real client addresses. On k3s, Traefik behind ServiceLB sees the node's address unless its Service uses `externalTrafficPolicy: Local` (a `HelmChartConfig` for traefik); otherwise every client lands in one rate-limit bucket. Check a request in the audit log shows your real IP before turning it on.
- **Body size and timeouts:** set your ingress controller's request-body limit as described under Reverse proxy (Traefik has none; ingress-nginx: `nginx.ingress.kubernetes.io/proxy-body-size: 40m`, plus larger `proxy-read-timeout` / `proxy-send-timeout` for slow uploads). Traefik's entry point read timeout can also cut off a large upload on a slow link; raise it in its `HelmChartConfig` if that happens.
- **Changed `secret.existingSecret`:** `kubectl -n artifactgate rollout restart deploy/ag` (the chart can't see inside it; with `secret.values` a change restarts the pod by itself).
- **Volume:** `persistence.size` and `storageClass` can't be changed later on most classes (local-path can't grow): pick them up front.
- **Backups** (SQLite): `kubectl -n artifactgate exec deploy/ag -- node admin.mjs backup --out /data/backups/<name>` (needs room on the volume for a copy), then `kubectl -n artifactgate cp $(kubectl -n artifactgate get pod -l app.kubernetes.io/instance=ag -o name | cut -d/ -f2):/data/backups/<name> ./<name>`. Postgres: `pg_dump` from the database side (the image has no PostgreSQL tools) and back up the bucket or volume. The data volume survives `helm uninstall`.
- **Plain manifests** instead of Helm: `helm template ag deploy/helm/artifactgate -f my-values.yaml > artifactgate.yaml`, then `kubectl apply -f artifactgate.yaml`. That file (like Helm's release record) holds `secret.values` in plain text: beyond a homelab, use `secret.existingSecret` with a Secret you manage.

## Without Docker

Node 26 LTS and pnpm 9, from the repo root:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm start            # listens on $PORT (default 3000)
```

Run it from the repo root: the app reads `docs/`, `cli/`, `skills/` and the Mermaid bundle from there. (`.next/standalone/server.js` alone is only for images: it lacks static files and those folders unless you copy them in as the Dockerfile does.)

### Single-user mode

Just you, on your own computer, with no sign-in page: set `SINGLE_USER_EMAIL` (your address; the account is created as instance admin), keep `APP_URL=http://localhost:3000`, and start the server on this machine only:

```sh
SINGLE_USER_EMAIL=me@example.com pnpm start -H 127.0.0.1
```

Opening the app signs you in. Because nothing asks for a password, it refuses to: when `APP_URL` isn't `localhost`, `127.0.0.1` or `[::1]` (the server won't start); when a request's address isn't `APP_URL`'s (a website pointing its name at your computer); and when the port also answers on another address of this machine (the server checks before every sign-in, at most once a minute) — `next start` listens on every interface unless given `-H 127.0.0.1`. What you get is a normal session cookie, so other websites still can't act as you. Agents still use tokens: `ag login` (approved in the browser) and `ag watch` work as usual. It checks `PORT` too when set (with `docker run -p 8080:3000` the server answers on 3000 inside the container). Not for Docker: a container's port is published from its own network address. Never put a tunnel or local proxy in front of it that rewrites the Host header to `localhost` (ngrok `--host-header=rewrite`, cloudflared `httpHostHeader`): the server can't tell such a request from your own browser, and it would sign anyone in as you.

## Health checks

- `GET /healthz`: the process answers (liveness).
- `GET /readyz`: the database answers and storage takes a write; 503 with the failing check otherwise (readiness).

Both work on any host name (probes call by IP) and need no sign-in. The image's Docker `HEALTHCHECK` uses `/healthz`.

## Rate limits

Fixed limits, counted in the app's memory by default, or in the database with `RATE_LIMIT_STORE=database` (needed for several replicas: see below):

| What | Limit |
|---|---|
| Bad API tokens per client IP | 20 / minute; after that **every** request from that IP gets 429 (valid tokens too) until the oldest failure is a minute old |
| MCP / CLI calls per API token | 120 / minute |
| Publish attempts (new artifacts + versions, failed ones included) per user | 30 / minute (agents get a `rate_limited` tool error) |
| SSO sign-in starts per client IP | 20 / minute |
| Password sign-in | 5 wrong passwords per email (and per IP) → 15-minute lock |
| Forgot password | 3 / hour per email, 10 / hour per IP |
| Staged uploads (`begin_upload`) | count as publishes (30 / minute per user); at most 20 unfinished uploads per user (they expire after 24 h) |
| `ag login` code exchanges | 30 / minute per IP |
| OAuth app registrations (MCP sign-in) | 20 / hour per IP (IPv6: per /64) and 300 / hour for the whole server, also without `CLIENT_IP_HEADER` |
| OAuth token requests | 60 / minute per IP |

Per-IP limits only apply when `CLIENT_IP_HEADER` is set ([Configuration](configuration.md)).

## Reverse proxy

Migrations run on startup. Put a reverse proxy with TLS in front (Caddy, nginx, Traefik), forwarding **both** the app host and the wildcard content host to the app.

- **Paths:** send everything on the app host to the app. MCP clients find sign-in through `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server` and then use `/oauth/*`; if your proxy answers `/.well-known/` itself (e.g. for ACME certificates), let it keep only `/.well-known/acme-challenge/`.
- **Body size:** `/mcp` carries files as base64 inside JSON, so allow at least 4/3 × `MAX_UPLOAD_BYTES` + 1 MB (about 35 MB at the 25 MB default; nginx: `client_max_body_size 40m;`). Large artifacts can instead go through staged uploads (`PUT /api/uploads/<id>/files/<sha256>`, raw bytes, one file per request), which `ag` uses on its own above 4 MB.
- **Framing:** app pages send `X-Frame-Options: DENY` and `frame-ancestors 'none'`; don't strip them. Content responses set their own headers.

## Content domain

Artifacts are untrusted HTML written by agents, so they never run on the app's own address. Each version is served from its own subdomain of `CONTENT_DOMAIN` — `https://v-<versionId>.<CONTENT_DOMAIN>/t/<token>/…` — inside a sandboxed frame, with a short-lived link token instead of cookies.

- **Production:** use a separate domain you control (e.g. `CONTENT_DOMAIN=usercontent.example.net`, not a subdomain of the app), with a **wildcard DNS record and wildcard TLS certificate** for `*.usercontent.example.net` pointing at the same server. Best is a different registrable domain from the app's (`example.net` vs `example.com`), not just a different subdomain: content can then never set cookies the app would see. This matters most for PDF file artifacts, which browsers only display outside the sandbox.
- **Local dev:** the default `CONTENT_DOMAIN=content.localhost` works in Chrome and Firefox (they resolve `*.localhost` automatically). Safari doesn't — use Chrome, or set `CONTENT_DOMAIN` to a name that resolves to 127.0.0.1 with wildcards (e.g. `127-0-0-1.nip.io`).

## Database

- **SQLite** (`DB_DIALECT=sqlite`, `DATABASE_URL=file:./data/artifactgate.db`): fine for a team on one host.
- **Postgres** (`DB_DIALECT=postgres`, `DATABASE_URL=postgres://user:pass@host:5432/db`).
- **MySQL 8.0+ or MariaDB 10.11+** (`DB_DIALECT=mysql`, `DATABASE_URL=mysql://user:pass@host:3306/db`). Create the database as `utf8mb4` with the `utf8mb4_bin` collation (`create database artifactgate character set utf8mb4 collate utf8mb4_bin`) so names compare exactly, as on the other databases. Compose: `docker compose -f docker-compose.yml -f deploy/compose/docker-compose.mysql.yml up -d` (or `docker-compose.mariadb.yml`). Backups use `mysqldump` (and restore `mysql`): install the MySQL/MariaDB client tools where `admin backup` runs.
  - **MySQL 8.4+ connection** (its default `caching_sha2_password` login needs the server's RSA key, which the driver won't fetch in the clear by default). Pick one:
    - **Same private network** (what the MySQL compose file does): add `?allowPublicKeyRetrieval=true` to the URL, no TLS. Then limit who can reach the database: don't publish its port, allow only the app's hosts in a firewall, and create the user for the app's address only (`create user 'artifactgate'@'10.0.0.%' …`, not `'%'`). Anyone who can intercept traffic on that network could read the password, so never use it across networks you don't control.
    - **Any other network: TLS.** `?ssl={"rejectUnauthorized":true}` verifies the server certificate against the system CAs; for a private CA also set `NODE_EXTRA_CA_CERTS=/path/to/ca.pem`.
    - MariaDB and Unix-socket connections need neither.

## File storage

- **Local folder** (`STORAGE_DRIVER=local`, the default, `STORAGE_PATH=./data/blobs`): artifact files on the app's disk.
- **S3-compatible object storage** (`STORAGE_DRIVER=s3`): AWS S3, MinIO, Garage, Ceph RGW, Cloudflare R2, … Create the bucket first and give the key GetObject, PutObject, DeleteObject **and ListBucket** on it; set `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (and `S3_REGION`, `S3_PREFIX`, `S3_PATH_STYLE` as needed, see [Configuration](configuration.md)). `/readyz` fails when the bucket is missing or the key can't list it. No SDK is involved: plain HTTPS with AWS Signature v4.
- **Google Cloud Storage**: through its S3-compatible XML API with the S3 driver. Create an HMAC key for a service account (Cloud Storage › Settings › Interoperability) with Storage Object Admin on the bucket, then `STORAGE_DRIVER=s3`, `S3_ENDPOINT=https://storage.googleapis.com`, `S3_REGION=auto`, `S3_PATH_STYLE=true`, `S3_BUCKET`, and the HMAC access ID and secret as `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY`.
- **Azure Blob Storage** (`STORAGE_DRIVER=azure`): create a container, then set `AZURE_STORAGE_ACCOUNT`, `AZURE_STORAGE_KEY` (an account access key) and `AZURE_STORAGE_CONTAINER` (see [Configuration](configuration.md)). Signed with Shared Key over plain HTTPS, no Azure SDK. Garbage collection deletes with `If-Unmodified-Since`, so a file re-uploaded at the moment GC removes it is always kept. To try it locally, [Azurite](https://github.com/Azure/Azurite) (the open-source emulator): `deploy/compose/docker-compose.azurite.yml`.

## Observability

Logs are JSON lines on stdout (pino; `LOG_LEVEL`). For traces and metrics, point `OTEL_EXPORTER_OTLP_ENDPOINT` at an OpenTelemetry collector (OTLP over HTTP: Grafana Alloy/Tempo, Jaeger, SigNoz, the OpenTelemetry Collector, …). Off when unset.

- **Traces:** Next.js routes and rendering, incoming HTTP (not `/healthz`/`/readyz`), Postgres queries (statements, not parameter values), and one span per MCP tool call (`mcp <tool>`).
- **Metrics:** `artifactgate.mcp.calls` (by `tool`, `outcome`), `artifactgate.versions.created` (by `kind`), `artifactgate.rate_limit.refused` (by `limit`), `artifactgate.auth.failures` (by `kind`: `password`, `totp`, `totp_locked`), plus the SDK's HTTP metrics. Exported every 60 s.
- **Redaction:** before anything leaves the server, tokens in paths (content links `/t/<token>/`, `/reset/…`, `/verify/…`, `/invite/…`) become `[redacted]` in attributes, span names and error messages; query strings are dropped from URLs and query attributes are replaced (sign-in codes live there); client IP, peer address and user agent are not exported, and the resource carries only the service name (no host or process details). Request headers and bodies are never recorded. SQLite queries aren't traced (no instrumentation for it).
- **Shutdown:** the image sets `NEXT_MANUAL_SIG_HANDLE=true` so the last spans and metrics are flushed (up to 5 s) before the process exits on SIGTERM. Running without the image, set it too if you use OpenTelemetry.

## Several replicas

One replica handles a team easily. For more (or for zero-downtime upgrades), run several behind the load balancer:
- Postgres or MySQL/MariaDB, and S3/Azure/GCS storage: replicas can't share SQLite or a local folder.
- `RATE_LIMIT_STORE=database` on every replica, so the limits and the sign-in lock count across all of them (otherwise each replica allows the full amount).
- Nothing else: background jobs take turns through the database (each one runs on a single replica per interval; a replica that dies mid-job frees it after a timeout).

Helm: `replicaCount: 3` does this (it refuses SQLite or local storage, switches to rolling updates, and sets `RATE_LIMIT_STORE`).

## Background jobs

Run inside the app processes; with several replicas, one of them runs each job per interval:
- Daily cleanup: purges artifacts and folders deleted more than 30 days ago, files nothing references (files of unfinished staged uploads are kept until they expire), audit events older than `AUDIT_RETENTION_DAYS`, expired uploads, `ag login` and OAuth codes, dead refresh tokens, MCP apps nobody signed in with, and week-old expired `MCP:` tokens. By hand: `pnpm admin gc`.
- Google group sync every `GROUP_SYNC_INTERVAL` minutes, if configured. By hand: `pnpm admin group-sync`.

## Built-in guides

On first start ArtifactGate publishes its own documentation into a built-in entity **ArtifactGate** (slug `artifactgate`, or `artifactgate-docs` if that's taken), owned by a system user "ArtifactGate" (`docs@artifactgate.invalid`, which can't sign in):

- **How to use** project → **User guide** (from `docs/user/`). Every user can read it: existing users when it's created, new users when their account is created. It appears under **Library → Shared with me**.
- **Admin guide** project → **Admin guide** (from `docs/admin/`). Not shared: only instance admins see it.

On every start the guides are compared with `docs/`; if anything changed (including `APP_URL`, which appears in the download links), a new version is published, so edits made in the app are replaced by the repo version (history is kept). Delete a guide and it is never recreated; remove someone's access to "How to use" and it isn't re-added. `pnpm admin seed-docs` runs the check by hand. Without a `docs/` folder nothing is published.

The User guide links to `/downloads/ag.mjs`, `/downloads/SKILL.md` and `/downloads/artifactgate.skill` (both files as one skill package), so people without repo access can install the CLI and the agent skill. These three are public (no sign-in): they hold no instance data, and agents and `curl` can fetch them by link.

The app reads `docs/`, `cli/ag.mjs`, `skills/artifactgate/SKILL.md` and `node_modules/mermaid/dist/mermaid.min.js` from its working folder: a container image must include them.

## Backups

Back up together:
- the database,
- the stored files: `STORAGE_PATH` (content-addressed, safe to copy while running), or the S3 bucket (`admin.mjs backup` copies it into the backup; bucket versioning/replication is a good second copy),
- your secrets: `APP_SECRET` (stored login-provider secrets are encrypted with it) and `PASSWORD_PEPPER` (without it no password can be checked).

How: [Backup and restore](backup.md).

## Checklist

- [ ] `APP_URL` is the public https URL; `CONTENT_DOMAIN` is a separate domain with wildcard DNS + TLS.
- [ ] `APP_SECRET` (and `PASSWORD_PEPPER` if used) are random 32+ bytes, stored outside the repo, backed up.
- [ ] A sign-in provider or password login is configured, and a first admin exists.
- [ ] `CLIENT_IP_HEADER` matches your proxy, or is unset.
- [ ] Mail configured, or you're fine copying invite links by hand.
- [ ] Backups of database + stored files (`STORAGE_PATH` or the S3 bucket) scheduled.
- [ ] The proxy allows request bodies of about 4/3 × `MAX_UPLOAD_BYTES` + 1 MB on `/mcp`, and passes `/.well-known/oauth-*` and `/oauth/*` to the app.
- [ ] Your orchestrator probes `/readyz` (readiness) and `/healthz` (liveness).
