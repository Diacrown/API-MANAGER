#!/bin/sh
# Start-up for the container. /data is the persistent volume: vendors, secrets (.env), cache and API keys live there.
set -e
mkdir -p /data/suppliers
touch /data/.seeded-vendors
# Vendors that ship with the image are copied in ONCE each (a vendor you changed, removed or replaced is never put back), and a vendor that has never
# gone live gets a corrected set-up from a newer image. See src/seed.js. If this step ever fails the hub still starts.
node /app/src/seed.js /app/suppliers /data || echo "seed: skipped because of an error (the hub starts anyway)"
[ -f /data/.env ] || touch /data/.env
exec node /app/src/cli.js serve
