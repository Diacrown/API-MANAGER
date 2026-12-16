#!/bin/sh
# First start: seed the persistent volume with the vendors shipped in the image; never overwrite later edits.
set -e
mkdir -p /data
[ -d /data/suppliers ] || cp -r /app/suppliers /data/suppliers
[ -f /data/.env ] || touch /data/.env
exec node /app/src/cli.js serve
