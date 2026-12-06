#!/usr/bin/env bash
# Run Node tooling in the Playwright image (the host has no Node).
# The image also carries Chromium, so live-page tools work from here.
#   ./dev.sh npm ci            install dependencies
#   ./dev.sh npm test          run every workspace's tests
#   ./dev.sh extract <url>     load a live page and print what the extractors find
#   ./dev.sh capture <name> <url>   save a trimmed fixture to shared/test/fixtures/<name>.html
#   ./dev.sh search <store> "<query>" [--save <name>]   search a store live and print the results
#   ./dev.sh <any command>     run it in the container at the repo root
set -euo pipefail
cd "$(dirname "$0")"
IMAGE=mcr.microsoft.com/playwright:v1.64.0-noble
mkdir -p "$HOME/.cache/pricewatch-npm"
tty=(); [ -t 0 ] && [ -t 1 ] && tty=(-it)
run() {
  docker run --rm "${tty[@]}" --user "$(id -u):$(id -g)" --ipc=host \
    -e HOME=/tmp/home -e npm_config_cache=/npm-cache -e CAPTURE_COOKIES \
    -v "$PWD":/app -v "$HOME/.cache/pricewatch-npm":/npm-cache -w /app "$IMAGE" "$@"
}
case "${1:-}" in
  "") sed -n '2,10p' "$0" ;;
  extract) shift; run sh -c 'npm run -s build -w shared && node tools/extract-url.mjs "$@"' _ "$@" ;;
  capture) shift; run sh -c 'npm run -s build -w shared && node tools/capture-fixture.mjs "$@"' _ "$@" ;;
  search) shift; run sh -c 'npm run -s build -w shared && node tools/search-store.mjs "$@"' _ "$@" ;;
  *) run "$@" ;;
esac
