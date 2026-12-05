#!/bin/sh
# One-time setup of automatic extension updates on the computer running Brave
# (Linux, systemd). No root needed: everything is in your home folder.
#   curl -fsS https://<your pricewatch>/extension/install.sh | sh
#   (or download it, read it, then: sh install.sh [server] [folder])
# Installs ~/.local/bin/pricewatch-extension-update and a systemd user timer
# that runs it 1 minute after login and every 15 minutes, then runs it once.
set -eu
SERVER=${1:-@PRICEWATCH_URL@}  # filled in by the server that served this script
DIR=${2:-$HOME/pricewatch-extension}
case "$SERVER" in http://*|https://*) ;; *) echo "usage: sh install.sh https://<your pricewatch server> [folder]" >&2; exit 2;; esac
for c in curl tar sha256sum systemctl; do command -v "$c" >/dev/null || { echo "Needs $c" >&2; exit 1; }; done

mkdir -p "$HOME/.local/bin" "$HOME/.config/systemd/user"
curl -fsS "$SERVER/extension/pricewatch-extension-update" \
  | sed -e "s#@SERVER@#$SERVER#" -e "s#@DIR@#$DIR#" > "$HOME/.local/bin/pricewatch-extension-update"
chmod 755 "$HOME/.local/bin/pricewatch-extension-update"

cat > "$HOME/.config/systemd/user/pricewatch-extension-update.service" <<UNIT
[Unit]
Description=Update the pricewatch browser extension from $SERVER
After=network-online.target

[Service]
Type=oneshot
ExecStart=%h/.local/bin/pricewatch-extension-update --quiet
UNIT
cat > "$HOME/.config/systemd/user/pricewatch-extension-update.timer" <<UNIT
[Unit]
Description=Check for pricewatch extension updates every 15 minutes

[Timer]
OnStartupSec=1min
OnUnitActiveSec=15min

[Install]
WantedBy=timers.target
UNIT
systemctl --user daemon-reload
systemctl --user enable --now pricewatch-extension-update.timer >/dev/null
"$HOME/.local/bin/pricewatch-extension-update"
cat <<DONE

Automatic updates are on: every 15 minutes, into $DIR.
If Brave isn't loading the extension from there yet: brave://extensions →
Developer mode → Load unpacked → $DIR (then remove any older copy).
Check it any time:   systemctl --user list-timers pricewatch-extension-update.timer
Turn it off:         systemctl --user disable --now pricewatch-extension-update.timer
DONE
