# Backup and restore

A backup is a folder with the database, every stored file, and a `manifest.json`. Also keep `APP_SECRET` and `PASSWORD_PEPPER` safe somewhere else: a backup without them can't decrypt sign-in provider secrets or check passwords.

## Docker compose

```sh
scripts/backup.sh                       # SQLite: backups/<UTC time>/
scripts/backup.sh --postgres            # Postgres (with deploy/compose/docker-compose.postgres.yml)
scripts/restore.sh backups/<time>                # stops the app, restores, checks, starts it
scripts/restore.sh backups/<time> --postgres
```

Backups run while the app is up. Schedule `scripts/backup.sh` with cron (or a systemd timer) and copy `backups/` off the machine. The Postgres variant dumps from the database container, so the app image needs no client tools. `restore.sh` also works on a new host (it creates the containers first). These scripts were written against the compose files but haven't been run end to end yet: try a restore on a spare machine before you rely on them.

## Without Docker

```sh
pnpm admin backup --out /backups/ag-$(date -u +%Y%m%dT%H%M%SZ)
pnpm admin restore --from /backups/ag-… --force     # app stopped
```

- **SQLite:** the database is copied with `VACUUM INTO`, a consistent snapshot taken while the app writes.
- **Postgres:** `pg_dump --format=custom` (needs the PostgreSQL client tools). Restore first empties the app's schema (drop + create), then runs `pg_restore`, so tables from a newer version can't linger. The connection is passed through `PG*` environment variables, so the password never shows on a command line or in an error.
- Stored files are copied before **and** after the database: the first pass catches files the nightly cleanup might delete next, the second catches files uploaded meanwhile (cleanup never touches files younger than an hour). `manifest.json` is written last; a folder without it is an unfinished backup and restore refuses it. A failed backup removes its folder.
- `restore` refuses to replace an existing database without `--force`. SQLite: the backup is copied next to the database and swapped in with one rename, so a failed copy leaves the old one untouched. **Stop the app first**: restoring under a running app gives it a database that changes under its feet. A backup from an older version is migrated when it is opened (the restore's own check does that).

## Checking stored files

`pnpm admin check` reads every file that any version uses and verifies its content against its name (sha256). Missing or damaged files are listed with the artifacts and versions that use them; exit code 1. `--fast` only checks that files exist. Run it after a restore (the restore does) or after disk trouble.

## Support bundle

`pnpm admin support-bundle > support.json` collects what helps with a bug report: app and Node versions, platform, which features are configured (yes/no only), applied migrations, row counts and a quick file check. It contains no secrets, URLs, names, emails or artifact content: read it before sending it anyway.

## With S3 storage

With `STORAGE_DRIVER=s3` the backup reads every stored file through the bucket into the backup folder (same layout), and a restore writes them back into the configured bucket. `scripts/backup.sh --postgres` / `scripts/restore.sh --postgres` copy `/data/blobs` and refuse to run with S3; use `admin.mjs backup` / `restore` instead. Restore checks that every file in the backup matches its hash before it touches the database. For large stores, bucket versioning or replication on the storage side is usually the better copy of the files; the database backup is still needed either way.
