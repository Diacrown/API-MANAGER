#!/bin/bash
# One-time setup of a fresh Ubuntu 24.04 server. Run as root:  sudo bash setup-server.sh
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run with sudo"; exit 1; }
export DEBIAN_FRONTEND=noninteractive
apt-get update -y && apt-get upgrade -y
apt-get install -y docker.io docker-compose-v2 git ufw fail2ban unattended-upgrades curl
systemctl enable --now docker fail2ban
# automatic security updates
dpkg-reconfigure -f noninteractive unattended-upgrades
# a little swap so a busy moment cannot crash a small server
if ! swapon --show | grep -q .; then fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile && echo '/swapfile none swap sw 0 0' >> /etc/fstab; fi
# firewall: ssh (rate limited), http, https. (The hub itself is never published; only Caddy is.)
ufw default deny incoming && ufw default allow outgoing
ufw limit 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp
ufw --force enable
# the data folder, owned by the unprivileged user inside the container (uid 1000)
mkdir -p /srv/stockhub/data /var/backups/stockhub
chown 1000:1000 /srv/stockhub/data && chmod 700 /srv/stockhub/data /var/backups/stockhub
echo "Server ready. Next: clone the project, create deploy/.env and run deploy/make-admin-login.sh (see docs/DEPLOY_AWS.md)."
