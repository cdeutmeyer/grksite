#!/bin/bash
# One-time setup on Raspberry Pi OS Lite 64-bit. Run as the pi user with sudo.
set -euo pipefail

APP_DIR="${APP_DIR:-/home/pi/grksite}"
NODE_MAJOR="${NODE_MAJOR:-22}"

if [[ "$(uname -m)" != "aarch64" ]]; then
	echo "Use Raspberry Pi OS Lite 64-bit (uname -m should be aarch64)." >&2
	exit 1
fi

sudo apt-get update
sudo apt-get install -y ca-certificates curl

if ! command -v node >/dev/null 2>&1; then
	curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | sudo -E bash -
	sudo apt-get install -y nodejs
fi

if ! command -v cloudflared >/dev/null 2>&1; then
	curl -fsSL -o /tmp/cloudflared.deb \
		https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64.deb
	sudo dpkg -i /tmp/cloudflared.deb
	rm -f /tmp/cloudflared.deb
fi

mkdir -p "$APP_DIR"
sudo mkdir -p /etc/cloudflared
sudo cp "$(dirname "$0")/grksite.service" /etc/systemd/system/grksite.service
sudo systemctl daemon-reload
sudo systemctl enable grksite.service

echo "Node $(node -v), cloudflared $(cloudflared --version | head -1)"
echo "App dir: $APP_DIR"
echo "Next: copy the app here, npm install --omit=dev in backend, then systemctl start grksite"
