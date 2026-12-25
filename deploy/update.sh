#!/bin/sh
# Install the latest version from GitHub (your data and settings are untouched). Run with:  sudo sh update.sh
set -e
cd "$(dirname "$0")"
OWNER=$(stat -c %U .)
# download as the person who owns the checkout (so their GitHub login is used and files keep their owner), build as root
if [ "$(id -u)" = 0 ] && [ "$OWNER" != root ]; then sudo -H -u "$OWNER" git pull --ff-only; else git pull --ff-only; fi
docker compose up -d --build
docker image prune -f
docker compose ps
