# Moving the Stock Hub to AWS (about 45 minutes)

**What you get:** the hub runs 24/7 on a small server in Mumbai with a fixed IP address, automatic https, a second login in front of the console, daily backups and one-command updates.

**Recommended server:** Amazon Lightsail, **Mumbai (ap-south-1)**, Ubuntu 24.04 LTS, **2 GB plan** (about US$10-12 a month; check the current price on the Lightsail page). Lightsail includes the static IP and data transfer, has one-click snapshots and a simple firewall, and can be moved to a larger plan with a few clicks. Mumbai is close to your Indian vendors (Akarsh, Sun Diam and others).

> Files in `deploy/` were written without a live server to test on. Follow the steps in order; if any step prints an error, copy the error and send it to me.

## 0. Have ready
* Your AWS login (turn on **MFA** for it: AWS console > your name > Security credentials > Multi-factor authentication).
* Access to your domain's DNS (e.g. where `diacrown.com` is managed). You will add one record, e.g. `stock.diacrown.com`.
* The new passwords you chose for the vendors you are rotating.

## 1. Create the server (AWS console)
1. Open **Lightsail** (search "Lightsail"). Region: **Mumbai, Zone A**.
2. **Create instance** > Linux/Unix > **OS only** > **Ubuntu 24.04 LTS**.
3. Plan: **2 GB RAM**. Name it `stockhub`. Create.
4. **Enable automatic snapshots** (instance > Snapshots > Automatic snapshots > on, e.g. 3 AM).
5. **Networking** tab: **Create static IP**, attach it to `stockhub`. Note the IP (e.g. `13.x.x.x`).
6. **Networking > IPv4 Firewall**: keep only **HTTP 80**, **HTTPS 443**, and **SSH 22**. Edit SSH: tick "Restrict to IP addresses" and add your own IP address (and leave "Lightsail browser SSH/RDP" ticked).

## 2. Point your domain at it
At your DNS provider add an **A record**: name `stock` (or what you chose), value = the static IP. Wait a few minutes. (Caddy needs this before it can get the https certificate.)

## 3. Prepare the server
Open the instance in Lightsail and click **Connect using SSH** (browser terminal). Then:
```bash
sudo apt-get update && sudo apt-get install -y git
git clone https://github.com/Diacrown/api-manager.git ~/api-manager
```
The repository is private, so git will ask for a login: use a **read-only deploy key** or a GitHub token (GitHub > Settings > Developer settings > Fine-grained tokens > only this repository > Contents: read-only). Then:
```bash
cd ~/api-manager/deploy
sudo bash setup-server.sh
```

## 4. Configure
```bash
cd ~/api-manager/deploy
cp .env.example .env && chmod 600 .env
nano .env          # set DOMAIN, ACME_EMAIL and HUB_ADMIN_PASSWORD (long random); save with Ctrl+O, Enter, Ctrl+X
sudo sh make-admin-login.sh      # the extra login that guards the console (choose a different password)
```
You will have **two** passwords for the console: this gate login, then the hub's own `HUB_ADMIN_PASSWORD`. Keep both in a password manager.

## 5. Start it
```bash
sudo docker compose up -d --build
sudo docker compose ps          # hub and caddy should be "running" (hub "healthy")
sudo docker compose logs --tail 50
```
Open `https://stock.yourdomain.com/admin/`: the browser asks for the gate login, then the hub login.

## 6. Bring your data from the PC
1. On the PC: close the hub (so nothing is being written).
2. In PowerShell, in your project folder (use your own key file; Lightsail > Account > SSH keys > download the default key):
```powershell
ssh -i C:\path\to\LightsailDefaultKey.pem ubuntu@STATIC_IP "mkdir -m 700 /tmp/stockhub-import"
scp -i C:\path\to\LightsailDefaultKey.pem -r data suppliers .env ubuntu@STATIC_IP:/tmp/stockhub-import/
```
3. On the server:
```bash
sudo mkdir -p /srv/stockhub/data
sudo cp -r /tmp/stockhub-import/data/. /srv/stockhub/data/
sudo cp -r /tmp/stockhub-import/suppliers /srv/stockhub/data/
sudo cp /tmp/stockhub-import/.env /srv/stockhub/data/.env
sudo sed -i '/^\(ADMIN_PASSWORD\|HOST\|PORT\|PUBLIC_BASE_URL\)=/d' /srv/stockhub/data/.env
sudo chown -R 1000:1000 /srv/stockhub/data && sudo chmod 600 /srv/stockhub/data/.env
sudo rm -rf /tmp/stockhub-import
cd ~/api-manager/deploy && sudo docker compose restart hub
```
That moves your vendor logins, edits to vendors, markup, API keys and cached stock. (If you are starting fresh, skip this and enter the logins on each vendor's Credentials tab.)

## 7. Check and finish
* **Tell vendors the new IP** if they limit access by IP address (give them the static IP).
* In the console, open each vendor and click **Run auto-setup**; the Dashboard checklist shows what is left.
* Test the public feed from anywhere: `curl -H "x-api-key: YOUR_KEY" "https://stock.yourdomain.com/api/stock/VENDOR?limit=2"`.
* Point your website at `https://stock.yourdomain.com/api/...` instead of the PC.
* Only after everything works, switch the PC hub off for good.

## 8. Backups, updates, security
* **Daily file backup:** `sudo crontab -e` and add `30 2 * * * DATA_PATH=/srv/stockhub/data sh /home/ubuntu/api-manager/deploy/backup.sh` (keeps 14 copies in `/var/backups/stockhub`, readable by root only; they contain your vendor logins). Lightsail snapshots (step 1) back up the whole server too.
* **Update to the latest version:** `sudo sh ~/api-manager/deploy/update.sh` (it downloads as you and rebuilds as root)
* **Logs:** `sudo docker compose logs -f hub` (from the deploy folder).
* **Security you now have:** the hub is never exposed directly (only Caddy on 80/443), https certificates renew themselves, firewall + fail2ban + automatic security updates, a second console login, vendor logins only on the server's disk.
* **Two-factor login (do this on day one):** open the console → **Security** → enter your admin password → **Set up** → add the setup key to an authenticator app (Google/Microsoft Authenticator, Authy, 1Password) → type the first code → save the 8 recovery codes in your password manager. From then on sign-in needs the password and a code.
* **Lost phone *and* recovery codes?** On the server: `cd ~/api-manager/deploy && sudo docker compose exec hub node src/cli.js reset-2fa`, then sign in with the password and set it up again.
* **Picture links:** the combined feed serves pictures from your own domain (Combined feed → *Pictures, videos and certificates*), so partners never see the vendor's website. Pictures are downloaded once and cached under `data/media` (limited to about 1.5 GB, old ones expire after a week; it is not part of the daily backup). If you put a CDN in front, `/api/media/...` links may be cached freely: they need no key and never change.
* **Do these too:** MFA on AWS and GitHub, never use the AWS root user for daily work, rotate the passwords/tokens that were shared in chat (Glow Star, Shree Krishna, Akarsh), keep SSH restricted to your IP.

## Growing 10x
* **Reads (your website and partners):** one small server handles a very large number of calls to `/api/stock` because answers are built from memory. If you ever need more, put a CDN (CloudFront or Cloudflare) in front, but only with the **`x-api-key` header included in the cache key** (otherwise a cached answer for one key is handed to everyone, including people without a key). Safer first step: ask partners to use `/api/changes?since=...` instead of re-downloading everything, and keep the per-key rate limit (`API_RATE_LIMIT_PER_MINUTE`, default 300).
* **Size:** Lightsail > Manage > **Change plan** to 4 GB / 8 GB when memory use grows (keep an eye on `sudo docker stats`).
* **Stock volume:** the hub keeps each vendor's list in memory. That is fine for a few hundred thousand stones in total; beyond that we move the stock into a database (PostgreSQL) and run the refresh as a separate worker.
* **Safety:** when you outgrow Lightsail, the same Docker setup moves to EC2 / ECS with an Application Load Balancer; nothing else changes.
