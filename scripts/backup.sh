#!/usr/bin/env bash
# Backup of a docker compose install into ./backups/<UTC timestamp>/ (same layout as `admin.mjs backup`).
#   scripts/backup.sh              # SQLite (docker-compose.yml)
#   scripts/backup.sh --postgres   # Postgres (docker-compose.yml + deploy/compose/docker-compose.postgres.yml)
# Safe while the app runs. Restore with scripts/restore.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
stamp=$(date -u +%Y%m%dT%H%M%SZ)
out="backups/$stamp"
mkdir -p backups

if [[ "${1:-}" == "--postgres" ]]; then
  compose=(docker compose -f docker-compose.yml -f deploy/compose/docker-compose.postgres.yml)
  if "${compose[@]}" config 2>/dev/null | grep -Eq "STORAGE_DRIVER: \"?s3"; then
    echo "STORAGE_DRIVER=s3: files live in the bucket, not /data/blobs. Use: docker compose exec app node admin.mjs backup --out /data/backups/<name> (with pg_dump available), or back up the bucket and pg_dump separately." >&2
    exit 1
  fi
  mkdir "$out"
  trap 'rm -rf "$out"' ERR # never leave a half-written backup behind
  # Files, then the database, then files again (see src/jobs/backup.ts): nothing a backed-up version needs is missed.
  "${compose[@]}" cp app:/data/blobs "$out/storage"
  # The app image has no PostgreSQL client tools: dump from the database container.
  "${compose[@]}" exec -T db pg_dump -U artifactgate --format=custom --no-owner artifactgate > "$out/artifactgate.pgdump"
  "${compose[@]}" cp app:/data/blobs/. "$out/storage"
  find "$out/storage" -type f ! -regex '.*/[0-9a-f]\{64\}' -delete # in-flight .tmp/.gc leftovers aren't data
  files=$(find "$out/storage" -type f | wc -l | tr -d ' ')
  printf '{\n  "format": 1,\n  "createdAt": "%s",\n  "dialect": "postgres",\n  "database": "artifactgate.pgdump",\n  "files": %s\n}\n' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$files" > "$out/manifest.json"
else
  compose=(docker compose)
  "${compose[@]}" exec -T app node admin.mjs backup --out "/data/backups/$stamp"
  "${compose[@]}" cp "app:/data/backups/$stamp" "$out"
  "${compose[@]}" exec -T app rm -rf "/data/backups/$stamp" # keep the data volume from growing
fi
echo "backup written to $out"
