#!/bin/bash
# Same release as deploy/deploy.ps1, for the Mint machine.
set -euo pipefail

TARGET="${1:-grksite}"
APP_DIR="${2:-/home/pi/grksite}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "Building frontend..."
npm run build

stage="$(mktemp -d)"
tar_file="$(mktemp --suffix=.tar.gz)"
cleanup() { rm -rf "$stage" "$tar_file"; }
trap cleanup EXIT

mkdir -p "$stage/backend/src" "$stage/frontend" "$stage/deploy"
cp backend/package.json "$stage/backend/"
cp -a backend/src/. "$stage/backend/src/"
cp -a frontend/build "$stage/frontend/build"
cp deploy/grksite.service "$stage/deploy/"
tar -czf "$tar_file" -C "$stage" .

echo "Copying to ${TARGET}:${APP_DIR} ..."
scp "$tar_file" "${TARGET}:/tmp/grksite-pi.tar.gz"
ssh "$TARGET" "rm -rf '$APP_DIR/frontend/build' '$APP_DIR/backend/src'; mkdir -p '$APP_DIR'; tar -xzf /tmp/grksite-pi.tar.gz -C '$APP_DIR'; rm -f /tmp/grksite-pi.tar.gz; cd '$APP_DIR/backend'; npm install --omit=dev; sudo cp '$APP_DIR/deploy/grksite.service' /etc/systemd/system/grksite.service; sudo systemctl daemon-reload; sudo systemctl restart grksite.service"
ssh "$TARGET" "curl -fsS http://127.0.0.1:3001/api/health"
echo "Deployed to https://chaddeutmeyer.com"
