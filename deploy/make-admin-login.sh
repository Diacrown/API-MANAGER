#!/bin/sh
# Creates deploy/admin-auth.caddy: the extra login that protects /admin/ (the console) before the hub's own password.
set -e
cd "$(dirname "$0")"
printf 'Choose a username for the console gate [admin]: '; read -r user; user=${user:-admin}
case "$user" in *[!A-Za-z0-9._-]*|'') echo "Use letters, digits . _ - only"; exit 1;; esac
printf 'Choose a password (typing is hidden): '; stty -echo; read -r pw; stty echo; echo
[ ${#pw} -ge 12 ] || { echo "Use at least 12 characters"; exit 1; }
hash=$(printf '%s\n' "$pw" | docker run --rm -i caddy:2 sh -c 'read -r p; caddy hash-password --plaintext "$p"')
umask 077
printf 'basic_auth {\n\t%s %s\n}\n' "$user" "$hash" > admin-auth.caddy
echo "Saved deploy/admin-auth.caddy (the password itself is not stored)."
