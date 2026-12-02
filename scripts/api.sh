#!/usr/bin/env bash
# Call the pricewatch API with the key from .env.
#   ./scripts/api.sh GET  /api/items
#   ./scripts/api.sh POST /api/items '{"url":"https://…","title":"…"}'
#   ./scripts/api.sh POST /api/items/1/check
# PRICEWATCH_URL overrides the address (default http://127.0.0.1:$PRICEWATCH_PORT).
set -euo pipefail
cd "$(dirname "$0")/.."
key=$(grep -E '^API_KEY=' .env | cut -d= -f2-)
port=$(grep -E '^PRICEWATCH_PORT=' .env | cut -d= -f2- || true)
bind=$(grep -E "^BIND_ADDR=" .env | cut -d= -f2- || true)
base=${PRICEWATCH_URL:-http://${bind:-127.0.0.1}:${port:-8096}}
method=${1:?method}; path=${2:?path}; body=${3:-}
args=(-sS -X "$method" -H "Authorization: Bearer $key")
[ -n "$body" ] && args+=(-H 'Content-Type: application/json' --data "$body")
out=$(curl "${args[@]}" -w '\n%{http_code}' "$base$path")
code=${out##*$'\n'}; out=${out%$'\n'*}
if command -v jq >/dev/null && [ -n "$out" ]; then echo "$out" | jq .; else echo "$out"; fi
[ "$code" -lt 400 ] || { echo "HTTP $code" >&2; exit 1; }
