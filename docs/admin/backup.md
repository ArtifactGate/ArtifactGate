# Backup and restore

A backup is a folder with the database, every stored file, and a `manifest.json`. Also keep `APP_SECRET` and `PASSWORD_PEPPER` safe somewhere else: a backup without them can't decrypt sign-in provider secrets or check passwords.

## Docker compose

```sh
scripts/backup.sh                       # SQLite: backups/<UTC time>/
scripts/backup.sh --postgres            # Postgres (with docker-compose.postgres.yml)
scripts/restore.sh backups/<time>                # stops the app, restores, checks, starts it
scripts/restore.sh backups/<time> --postgres
```

Backups run while the app is up. Schedule `scripts/backup.sh` with cron (or a systemd timer) and copy `backups/` off the machine. The Postgres variant dumps from the database container, so the app image needs no client tools.

## Without Docker

```sh
pnpm admin backup --out /backups/ag-$(date -u +%Y%m%dT%H%M%SZ)
pnpm admin restore --from /backups/ag-… --force     # app stopped
```

- **SQLite:** the database is copied with `VACUUM INTO`, a consistent snapshot taken while the app writes.
- **Postgres:** `pg_dump --format=custom` (needs the PostgreSQL client tools); restore runs `pg_restore --clean --if-exists` into `DATABASE_URL`. The connection is passed through `PG*` environment variables, so the password never shows on a command line.
- Stored files are copied after the database. Files are never changed, and cleanup keeps anything younger than an hour, so every file a backed-up version needs is in the copy.
- `restore` refuses to replace an existing database without `--force`, and migrates a backup from an older version on the next start.

## Checking stored files

`pnpm admin check` reads every file that any version uses and verifies its content against its name (sha256). Missing or damaged files are listed with the artifacts and versions that use them; exit code 1. `--fast` only checks that files exist. Run it after a restore (the restore does) or after disk trouble.

## Support bundle

`pnpm admin support-bundle > support.json` collects what helps with a bug report: app and Node versions, platform, which features are configured (yes/no only), applied migrations, row counts and a quick file check. It contains no secrets, URLs, names, emails or artifact content: read it before sending it anyway.
