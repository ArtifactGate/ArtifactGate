#!/usr/bin/env bash
# Restores a backup made by scripts/backup.sh (or `admin.mjs backup`) into a docker compose install, also on a new
# host where the containers don't exist yet.
#   scripts/restore.sh backups/<stamp>              # SQLite
#   scripts/restore.sh backups/<stamp> --postgres   # Postgres
# Stops the app, replaces its data, checks every stored file, starts it again.
set -euo pipefail
cd "$(dirname "$0")/.."
from=${1:?usage: scripts/restore.sh <backup dir> [--postgres]}
[[ -f "$from/manifest.json" ]] || { echo "no manifest.json in $from: not a finished backup" >&2; exit 1; }
name=$(basename "$from")

if [[ "${2:-}" == "--postgres" ]]; then
  compose=(docker compose -f docker-compose.yml -f deploy/compose/docker-compose.postgres.yml)
  if "${compose[@]}" config 2>/dev/null | grep -Eq "STORAGE_DRIVER: \"?s3"; then
    echo "STORAGE_DRIVER=s3: this script copies files into /data/blobs. Restore the database with pg_restore and the files with admin.mjs restore, or from the bucket's own backup." >&2
    exit 1
  fi
  "${compose[@]}" up -d --no-start app # creates the containers (and volumes) on a new host
  "${compose[@]}" stop app
  "${compose[@]}" up -d db
  until "${compose[@]}" exec -T db pg_isready -U artifactgate -d artifactgate >/dev/null 2>&1; do sleep 1; done
  # An empty schema first: tables a newer version added must not survive (the restored migration list wouldn't know them).
  "${compose[@]}" exec -T db psql -v ON_ERROR_STOP=1 -U artifactgate -d artifactgate -c 'drop schema public cascade; create schema public;'
  "${compose[@]}" exec -T db pg_restore -U artifactgate --no-owner -d artifactgate < "$from/artifactgate.pgdump"
  "${compose[@]}" cp "$from/storage/." app:/data/blobs
  # docker cp writes as root: give the files back to the app's user, or later uploads fail.
  "${compose[@]}" run --rm --no-deps -u root app chown -R node:node /data
  "${compose[@]}" run --rm app node admin.mjs check
else
  compose=(docker compose)
  "${compose[@]}" up -d --no-start app
  "${compose[@]}" stop app
  "${compose[@]}" cp "$from" "app:/data/restore-$name"
  "${compose[@]}" run --rm -u root app chown -R node:node /data
  "${compose[@]}" run --rm app node admin.mjs restore --from "/data/restore-$name" --force
  "${compose[@]}" run --rm app rm -rf "/data/restore-$name"
fi
"${compose[@]}" start app
echo "restored from $from"
