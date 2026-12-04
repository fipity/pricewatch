#!/usr/bin/env bash
# Put a backup back as the live database.
#   ./scripts/restore.sh backups/<file>.db
# Stops pricewatch, keeps the current database as /data/pricewatch.db.before-restore
# (in the volume), copies the backup in as the server's own user, removes the old
# database's -wal/-shm files (they belong to the old file and must not be applied
# to the restored one), and starts pricewatch again.
set -euo pipefail
cd "$(dirname "$0")/.."
src=${1:?usage: ./scripts/restore.sh backups/<file>.db}
[ -f "$src" ] || { echo "No such file: $src" >&2; exit 1; }
src=$(realpath "$src")
echo "Restoring $(basename "$src") ($(du -h "$src" | cut -f1))"
docker compose stop pricewatch
docker compose run --rm --no-deps -T -v "$src:/restore.db:ro" --entrypoint sh pricewatch -c '
  set -e
  node -e "const { DatabaseSync } = require(\"node:sqlite\"); const r = new DatabaseSync(\"/restore.db\", { readOnly: true }).prepare(\"PRAGMA quick_check\").get(); if (r.quick_check !== \"ok\") { console.error(\"The backup failed its check: \" + r.quick_check); process.exit(1); }"
  if [ -f /data/pricewatch.db ]; then cp /data/pricewatch.db /data/pricewatch.db.before-restore; fi
  rm -f /data/pricewatch.db-wal /data/pricewatch.db-shm
  cp /restore.db /data/pricewatch.db
  echo "Copied in; the previous database is kept as /data/pricewatch.db.before-restore"
'
docker compose start pricewatch
echo "Started. Check it: ./scripts/api.sh GET /api/status"
