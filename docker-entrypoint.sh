#!/bin/sh
# Start-up for the container. /data is the persistent volume: vendors, secrets (.env), cache and API keys live there.
set -e
mkdir -p /data/suppliers
touch /data/.seeded-vendors
# Vendors that ship with the image are copied in ONCE each. A vendor you changed, removed (archived) or replaced is never put back,
# and vendors added in later versions appear automatically.
for d in /app/suppliers/*/; do
  name=$(basename "$d")
  grep -qx "$name" /data/.seeded-vendors && continue
  if [ ! -d "/data/suppliers/$name" ] && ! ls -d "/data/suppliers/_archive/$name-"* >/dev/null 2>&1; then cp -r "$d" "/data/suppliers/$name"; fi
  echo "$name" >> /data/.seeded-vendors
done
[ -f /data/.env ] || touch /data/.env
exec node /app/src/cli.js serve
