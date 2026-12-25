#!/bin/sh
# Daily backup of the data folder (vendors, .env with vendor logins, API keys, cache). Keeps 14 copies. Run from cron as root.
set -e
SRC=${DATA_PATH:-/srv/stockhub/data}; DEST=/var/backups/stockhub
umask 077
tar -czf "$DEST/stockhub-$(date +%Y%m%d-%H%M%S).tar.gz" --exclude=./media -C "$SRC" . # ./media is the picture cache: large and re-downloadable
ls -1t "$DEST"/stockhub-*.tar.gz | tail -n +15 | xargs -r rm --
