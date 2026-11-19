# Configuration

All settings are environment variables, read at startup (`.env` in development). An invalid value stops the app with a list of every problem.

Variables marked **secret** can also be read from a file: set `NAME_FILE=/path` instead of `NAME` (not both). Useful with Docker/Kubernetes secrets.

## Core

| Variable | Default | Meaning |
|---|---|---|
| `APP_URL` | required | Public URL of the app, e.g. `https://ag.example.com`. Used in links, OIDC callbacks and the MCP URL. |
| `CONTENT_DOMAIN` | required | Domain artifacts are served from (`v-<id>.<CONTENT_DOMAIN>`). Must not be a subdomain of the app. See [Deployment](deployment.md#content-domain). |
| `APP_SECRET` | required, **secret** | 32+ random bytes (`openssl rand -base64 48`); the `.env.example` value is refused in production. Signs content links and encrypts stored provider secrets. Changing it breaks stored login-provider secrets. |
| `DB_DIALECT` | required | `sqlite` or `postgres`. |
| `DATABASE_URL` | required, **secret** | `file:./data/artifactgate.db` (SQLite) or `postgres://user:pass@host:5432/db`. |
| `STORAGE_DRIVER` | `local` | Only `local` is supported. |
| `STORAGE_PATH` | required | Folder for artifact files, e.g. `./data/blobs`. |
| `MAX_UPLOAD_BYTES` | `26214400` (25 MB) | Total size of one artifact version. |
| `AUDIT_RETENTION_DAYS` | `365` | Audit events older than this are deleted by the daily cleanup. |
| `LOG_LEVEL` | `info` | pino level (`debug`, `info`, `warn`, `error`). |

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
