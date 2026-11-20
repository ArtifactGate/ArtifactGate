#!/usr/bin/env bash
# Restores a backup made by scripts/backup.sh (or `admin.mjs backup`) into a docker compose install.
#   scripts/restore.sh backups/<stamp>              # SQLite
#   scripts/restore.sh backups/<stamp> --postgres   # Postgres
# Stops the app, replaces its data, checks every stored file, starts it again.
set -euo pipefail
cd "$(dirname "$0")/.."
from=${1:?usage: scripts/restore.sh <backup dir> [--postgres]}
[[ -f "$from/manifest.json" ]] || { echo "no manifest.json in $from" >&2; exit 1; }
name=$(basename "$from")

if [[ "${2:-}" == "--postgres" ]]; then
  compose=(docker compose -f docker-compose.yml -f docker-compose.postgres.yml)
  "${compose[@]}" stop app
  "${compose[@]}" up -d db
  "${compose[@]}" exec -T db pg_restore -U artifactgate --clean --if-exists --no-owner -d artifactgate < "$from/artifactgate.pgdump"
  "${compose[@]}" cp "$from/storage/." app:/data/blobs
  "${compose[@]}" run --rm --no-deps app node admin.mjs check
else
  compose=(docker compose)
  "${compose[@]}" stop app
  "${compose[@]}" cp "$from" "app:/data/restore-$name"
  "${compose[@]}" run --rm app node admin.mjs restore --from "/data/restore-$name" --force
  "${compose[@]}" run --rm app rm -rf "/data/restore-$name"
fi
"${compose[@]}" start app
echo "restored from $from"
