# Configuration

All settings are environment variables, read at startup (`.env` in development). An invalid value stops the app with a list of every problem.

Variables marked **secret** can also be read from a file: set `NAME_FILE=/path` instead of `NAME` (not both). Useful with Docker/Kubernetes secrets.

## Core

| Variable | Default | Meaning |
|---|---|---|
| `APP_URL` | required | Public URL of the app, e.g. `https://ag.example.com`. Used in links, OIDC callbacks and the MCP URL. |
| `CONTENT_DOMAIN` | required | Domain artifacts are served from (`v-<id>.<CONTENT_DOMAIN>`). Must not be the app's host, a subdomain of it or a parent of it (checked at start). See [Deployment](deployment.md#content-domain). |
| `APP_SECRET` | required, **secret** | 32+ random bytes (`openssl rand -base64 48`); the `.env.example` value is refused in production. Signs content links and encrypts stored provider secrets. Changing it breaks stored login-provider secrets. |
| `MAX_UPLOAD_BYTES` | `26214400` (25 MB) | Total size of one artifact version. |
| `AUDIT_RETENTION_DAYS` | `365` | Audit events older than this are deleted by the daily cleanup. |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | off | OpenTelemetry collector base URL (OTLP over HTTP), e.g. `http://otel-collector:4318`. Set = traces and metrics are exported (see [Deployment](deployment.md#observability)). The other standard `OTEL_*` variables apply too (`OTEL_EXPORTER_OTLP_HEADERS` for auth, a **secret**; `OTEL_EXPORTER_OTLP_PROTOCOL`, `OTEL_TRACES_SAMPLER`, …). |
| `OTEL_METRIC_EXPORT_INTERVAL` | `60000` | Milliseconds between metric exports. |
| `OTEL_SERVICE_NAME` | `artifactgate` | Service name on the exported traces and metrics. |
| `LOG_LEVEL` | `info` | pino level (`debug`, `info`, `warn`, `error`). |

## Database

Holds everything except file contents: users, sign-in, entities, projects, artifact and version records, comments, tags, audit log.

- **SQLite**: one file, nothing to run. Fine for a team on one host.
- **Postgres**: when you already run Postgres or want managed backups.

| Variable | Default | Meaning |
|---|---|---|
| `DB_DIALECT` | required | `sqlite`, `postgres` or `mysql` (MySQL 8.0+ and MariaDB 10.11+). |
| `DATABASE_URL` | required, **secret** | `file:./data/artifactgate.db` (SQLite), `postgres://user:pass@host:5432/db` or `mysql://user:pass@host:3306/db` (MySQL 8.4+: add `?allowPublicKeyRetrieval=true` on a private network or `?ssl={"rejectUnauthorized":true}`, see [Deployment](deployment.md)). |

## Storage

Holds the artifact files themselves. Files are stored by their SHA-256, never changed, and shared between versions, so an unchanged file costs nothing on a new version. Back up storage together with the database ([Backup and restore](backup.md)).

- **`local`**: a folder on the app's disk. Simplest.
- **`s3`**: any S3-compatible store (AWS S3, MinIO, Garage, Ceph RGW, Cloudflare R2, …). Use it when the app's disk is small or temporary (e.g. Kubernetes without a volume).

| Variable | Default | Meaning |
|---|---|---|
| `STORAGE_DRIVER` | `local` | `local` (a folder), `s3` (any S3-compatible object store: AWS S3, MinIO, Garage, Ceph RGW, Cloudflare R2, Google Cloud Storage, …) or `azure` (Azure Blob Storage, or the Azurite emulator). |
| `STORAGE_PATH` | required for `local` | Folder for artifact files, e.g. `./data/blobs`. |
| `S3_ENDPOINT` | required for `s3` | Store URL, e.g. `https://s3.eu-west-1.amazonaws.com` or `http://minio:9000`. |
| `S3_BUCKET` | required for `s3` | Bucket name (create it first; ArtifactGate never creates or configures buckets). |
| `S3_REGION` | `us-east-1` | Region used in request signing. AWS: the bucket's region. MinIO accepts the default; Garage wants its `s3_region` (default `garage`); R2: `auto`. |
| `S3_ACCESS_KEY_ID` | required for `s3` | Access key with GetObject, PutObject, DeleteObject **and ListBucket** on the bucket (GC and backups list it; `/readyz` checks it; without it AWS answers 403 for a missing file). |
| `S3_SECRET_ACCESS_KEY` | required for `s3`, **secret** | Its secret key (or `S3_SECRET_ACCESS_KEY_FILE`). |
| `S3_PREFIX` | empty | Key prefix of folder names each ending in `/`, e.g. `artifactgate/`, to share a bucket. |
| `S3_PATH_STYLE` | `true` | `true`: `<endpoint>/<bucket>/<key>` (MinIO, most self-hosted). `false`: `<bucket>.<endpoint host>` (AWS virtual-hosted style). |
| `AZURE_STORAGE_ACCOUNT` | required for `azure` | Storage account name (`devstoreaccount1` for Azurite). |
| `AZURE_STORAGE_KEY` | required for `azure`, **secret** | The account's base64 access key (or `AZURE_STORAGE_KEY_FILE`). SAS tokens aren't supported. |
| `AZURE_STORAGE_CONTAINER` | required for `azure` | Blob container (create it first; ArtifactGate never creates containers). |
| `AZURE_STORAGE_ENDPOINT` | `https://<account>.blob.core.windows.net` | Blob service URL; other clouds or Azurite, e.g. `http://azurite:10000/devstoreaccount1`. |
| `AZURE_STORAGE_PREFIX` | empty | Blob name prefix of folder names each ending in `/`, e.g. `artifactgate/`, to share a container. |

## Sign-in

| Variable | Default | Meaning |
|---|---|---|
| `BOOTSTRAP_ADMIN_EMAIL` | — | The first sign-in with this verified email becomes instance admin. |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID` | — | Seed one OIDC provider at startup (set both or neither). Providers can also be added in the UI. |
| `OIDC_CLIENT_SECRET` | — , **secret** | Client secret for the seeded provider. |
| `OIDC_NAME` | — | Button label for the seeded provider. |
| `PASSWORD_PEPPER` | — , **secret** | 32+ random bytes. Turns on email + password sign-in. **Back it up.** |
| `PASSWORD_PEPPER_VERSION` | `1` | Raise when you change the pepper. |
| `PASSWORD_PEPPER_PREVIOUS`, `PASSWORD_PEPPER_PREVIOUS_VERSION` | — , **secret** | The old pepper during a rotation. |
| `BCRYPT_ROUNDS` | `12` | bcrypt cost, 4–15. |
| `CLIENT_IP_HEADER` | — | Header your reverse proxy sets with the client IP (`cf-connecting-ip`, `x-forwarded-for`). Unset = no per-IP sign-in limits. Never a header clients can set directly. |
| `RATE_LIMIT_STORE` | `memory` | Where rate limits and the sign-in lock count: `memory` (this process; one replica) or `database` (shared by every replica). Set `database` when running more than one replica. |
| `SINGLE_USER_EMAIL` | off | Single-user mode for a server on your own computer: this account (created as instance admin) is signed in without a sign-in page. Only with a `localhost` / `127.0.0.1` / `[::1]` `APP_URL`, no `CLIENT_IP_HEADER`, and a server reachable from this machine only — see [Deployment › Single-user mode](deployment.md#single-user-mode). |
| `PORT` | `3000` | Port the server listens on (read by Next; the image sets `3000`). Single-user mode also checks that this port can't be reached from other machines. |

Details: [Sign-in](sign-in.md).

## Mail

| Variable | Default | Meaning |
|---|---|---|
| `SMTP_URL` | — , **secret** | `smtp://user:pass@host:587` or `smtps://user:pass@host:465`. |
| `MAIL_FROM` | — | `ArtifactGate <noreply@example.com>`. Set both or neither. |

Without mail, invite and reset links are shown in the UI to copy by hand.

## Google Workspace groups

| Variable | Default | Meaning |
|---|---|---|
| `GOOGLE_SERVICE_ACCOUNT_JSON` | — , **secret** | Service account key JSON (with domain-wide delegation). |
| `GOOGLE_ADMIN_SUBJECT` | — | Workspace admin account the service account acts as. Set both or neither. |
| `GROUP_SYNC_INTERVAL` | `15` | Minutes between group syncs. |

Details: [Google groups and linked domains](google-groups.md).
