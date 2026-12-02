#!/usr/bin/env bash
# Build the Brave/Chromium extension into extension/dist (Load unpacked from there).
# On another machine, pull it from this server over Tailscale or the LAN, e.g.:
#   rsync -a --delete <user>@<server>:<path-to>/pricewatch/extension/dist/ ~/pricewatch-extension/
# then click the reload icon on the extension in brave://extensions.
set -euo pipefail
cd "$(dirname "$0")/.."
./dev.sh sh -c 'npm run -s build -w shared && npm run -s build -w extension' | tail -3
echo "Built: $PWD/extension/dist (version $(grep -o '"version": "[^"]*"' extension/public/manifest.json | cut -d'"' -f4))"
