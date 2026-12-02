#!/usr/bin/env bash
# Consistent copy of the pricewatch database (safe while the server is running).
#   ./scripts/backup.sh [dir]     → <dir>/pricewatch-YYYYMMDD-HHMMSS.db  (default ./backups)
# Restore: docker compose stop pricewatch, copy the file into the volume as
# /data/pricewatch.db (docker compose cp <file> pricewatch:/data/pricewatch.db), start it.
set -euo pipefail
cd "$(dirname "$0")/.."
dir=${1:-backups}
mkdir -p "$dir"
name="pricewatch-$(date +%Y%m%d-%H%M%S).db"
docker compose exec -T pricewatch node -e '
  const { DatabaseSync, backup } = require("node:sqlite");
  const db = new DatabaseSync(process.env.DB_PATH, { readOnly: true });
  backup(db, "/tmp/backup.db").then((pages) => { db.close(); console.error(`copied ${pages} pages`); });
'
docker compose cp pricewatch:/tmp/backup.db "$dir/$name" >/dev/null 2>&1
docker compose exec -T pricewatch rm -f /tmp/backup.db
echo "Backup: $dir/$name ($(du -h "$dir/$name" | cut -f1))"
