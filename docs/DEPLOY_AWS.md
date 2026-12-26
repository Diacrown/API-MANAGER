# Moving the Stock Hub to AWS: step by step (about 60 minutes)

**What you get:** the hub runs 24/7 on a small server in Mumbai with a fixed IP address, automatic https, a second login in front of the console, daily backups and one-command updates.

**Server:** Amazon Lightsail, **Mumbai (ap-south-1)**, Ubuntu 24.04 LTS, **2 GB plan** (about US$10-12 a month; check the price on the Lightsail page). Lightsail includes the fixed IP, data transfer, one-click snapshots and a simple firewall, and can move to a bigger plan with a few clicks. Mumbai is close to your Indian vendors.

> The files in `deploy/` were written without a live server to test on. Follow the steps in order. Every step says **what you should see**. If anything else appears, stop, copy the message and send it to me.

**How to read the boxes:** `grey code blocks` are typed or pasted exactly as shown. Anything in CAPITALS (like `YOUR_DOMAIN`) is for you to replace.

---

## Part A: before you start (20 minutes)

### A1. Which AWS login to use: root or IAM user?
**Use an IAM user for everything in this guide. Keep the root user locked away.**
* The **root user** is the email address you signed up to AWS with. It can do anything, including closing the account and changing billing, and it cannot be restricted. If its password leaks, the whole account is gone.
* An **IAM user** is a separate sign-in you create, allowed to do only what you give it. If it leaks you switch it off and the account is safe.
* Use root only for: the one-time steps below, billing/payment changes, and recovering access.

**Step 1: lock the root user (once).**
1. Sign in at <https://console.aws.amazon.com> choosing **Root user** and your account email.
2. Click your account name (top right) > **Security credentials**.
3. Under **Multi-factor authentication (MFA)** choose **Assign MFA device**, pick **Authenticator app**, scan the QR code with Google Authenticator / Authy / 1Password, and enter two codes in a row.
4. *You should see:* your MFA device listed. Do not create access keys for root.

**Step 2: let IAM users see billing (once, still as root).** Click your account name > **Account**. Scroll to **IAM user and role access to Billing information** > **Edit**, tick **Activate IAM Access**, **Update**. (Without this your everyday user cannot set up the budget in A2.)

**Step 3: create your everyday user (still as root).**
1. In the search bar type **IAM** > **Users** > **Create user**.
2. User name: `diacrown-admin`. Tick **Provide user access to the AWS Management Console** > **I want to create an IAM user** > **Custom password** (save it in your password manager). Untick "must create a new password" if you like.
3. Lightsail has no ready-made AWS policy, so make one first (about a minute). In a new browser tab: **IAM** > **Policies** > **Create policy** > **JSON** tab, delete what is there and paste this, then **Next**, name it `StockhubLightsailFull`, **Create policy**:
   `{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":"lightsail:*","Resource":"*"}]}`
   Back on the user page: **Next** > **Attach policies directly**. Click the refresh button, search and tick **StockhubLightsailFull**. Also tick **AWSCloudShellFullAccess** (so the user can open CloudShell). Optionally search and tick **Billing** (the AWS-managed policy named *Billing*: it gives this user access to the billing pages, which you need to create the budget. It is broad, so if you prefer, skip it and create the budget as root in A2).
4. Next > **Create user**. Copy the **Console sign-in URL** shown (it looks like `https://123456789012.signin.aws.amazon.com/console`) and bookmark it.
5. Open that user > **Security credentials** > **Assign MFA device** > Authenticator app. Do the same two-code check.

**Step 4: sign out, then sign in as `diacrown-admin`** using the bookmarked URL (or on the normal sign-in page choose **IAM user** and enter the 12-digit account id). *From here on, every step in this guide uses this user.* Lightsail does not need any other permission.

### A2. Get an alarm for surprise bills
1. In the console search bar type **Budgets** > **Create budget** > **Use a template** > **Monthly cost budget**.
2. Amount: **25** (US$). Put your email in the alert box. Create.
3. *You should see:* the budget listed. You will get an email if spending nears the amount.
4. If the Budgets page says *access denied*, sign out and create this one budget as the root user (the only other thing root is needed for), then go back to `diacrown-admin`.

### A3. Things to have ready
* The name you will use for the hub, for example **`stock.diacrown.com`** (a sub-domain of a domain you own), and access to that domain's DNS settings (wherever you bought the domain).
* An email address for the https certificate notices.
* A password manager open, to save every password below.

---

## Part B: create the server (10 minutes)

### B1. Create the instance
1. In the console search bar type **Lightsail** and open it.
2. Top right of the page, check the region. If it does not say **Mumbai**, open the region menu and pick **Mumbai, Zone A (ap-south-1a)**.
3. Click **Create instance**.
4. **Select a platform:** Linux/Unix. **Select a blueprint:** *OS only* > **Ubuntu 24.04 LTS**.
5. Scroll to **Choose your instance plan** and pick the **2 GB RAM** plan.
6. **Name your instance:** `stockhub`. Click **Create instance**.
7. *You should see:* the instance `stockhub` with state **Pending**, then **Running** after about a minute.

### B2. Give it a fixed IP address
1. Click the instance name > **Networking** tab.
2. Under **IPv4 networking** click **Create static IP** > keep `stockhub` selected > **Create**.
3. *You should see:* an address like `13.x.x.x`. **Write it down**. This is your **static IP**. (Without this step the address changes whenever the server restarts.)

### B3. Lock the firewall
1. Still on the **Networking** tab, scroll to **IPv4 Firewall**.
2. You will see rules for **SSH (22)** and **HTTP (80)**. Click **Add rule** > **HTTPS (443)** > Create.
3. Next to **SSH** click the pencil icon > tick **Restrict to IP addresses** > add **your own public IP** (search "what is my ip" on Google) > keep **Lightsail browser SSH/RDP** ticked > Save.
4. If the page also shows an **IPv6 Firewall** section, do the same there: restrict **SSH** to your IPv6 address, or delete the SSH rule (the Lightsail browser SSH button keeps working). Otherwise the restriction above only covers IPv4.
5. *You should see:* three rules: SSH (restricted), HTTP, HTTPS.
   *(If your home IP changes often, skip the restriction; the server also rate-limits SSH logins.)*

### B4. Turn on automatic backups of the whole server
1. Click the **Snapshots** tab > **Enable automatic snapshots** > choose a quiet time such as **03:00** > Save.
2. Also click **Create snapshot**, name it `stockhub-clean-start`. It is your "undo everything" point.

---

## Part C: point your domain at it (5 minutes plus waiting)

1. Open your domain's DNS settings (GoDaddy, Namecheap, Cloudflare, BigRock, wherever the domain lives).
2. **Add record**: Type **A**, Name/Host **`stock`** (for `stock.diacrown.com`), Value **your static IP**, TTL automatic.
3. **Cloudflare users:** set the cloud icon to **DNS only** (grey) for now. You can change it later.
4. Check it worked: open <https://dnschecker.org>, type `stock.diacrown.com`, type **A**. *You should see:* your static IP on most rows. This can take a few minutes up to an hour. Move on once it shows.

The https certificate is fetched the first time the hub starts, so the name must already point at the server (otherwise Part G shows a certificate error; just wait and retry).

---

## Part D: let the server read your GitHub code (5 minutes)

The code repository is private, so the server needs a **read-only key**. This is safer than typing a password: the key can only *read* this one repository.

1. In Lightsail click your instance > **Connect** tab > **Connect using SSH**. A black terminal opens in the browser.
2. Paste these two lines (one at a time) and press Enter:

```bash
sudo apt-get update && sudo apt-get install -y git
ssh-keygen -t ed25519 -N "" -C "stockhub-server" -f ~/.ssh/id_ed25519
```
3. Show the public half of the key:

```bash
cat ~/.ssh/id_ed25519.pub
```
   *You should see:* one line starting `ssh-ed25519 AAAA...`. Select it with the mouse and copy it.
4. In your browser open your repository on GitHub > **Settings** > **Deploy keys** > **Add deploy key**. Title `stockhub-server`, paste the line, **leave "Allow write access" UNTICKED**, **Add key**.
5. Back in the terminal, download the code:

```bash
ssh-keyscan github.com >> ~/.ssh/known_hosts
git clone git@github.com:Diacrown/API-MANAGER.git ~/api-manager
```
   *You should see:* `Cloning into '/home/ubuntu/api-manager'...` and no errors. If it says "Permission denied (publickey)", the deploy key was not saved in step 4.

---

## Part E: install the server software (5 minutes)

```bash
cd ~/api-manager/deploy
sudo bash setup-server.sh
```
This installs Docker, a firewall, fail2ban (blocks password guessers), automatic security updates and a little swap memory. It takes a few minutes and prints a lot.

*You should see, at the very end:* `Server ready. Next: clone the project, create deploy/.env and run deploy/make-admin-login.sh`.

Check Docker works:

```bash
sudo docker run --rm hello-world
```
*You should see:* "Hello from Docker!".

---

## Part F: configure it (10 minutes)

### F1. The settings file
```bash
cd ~/api-manager/deploy
cp .env.example .env && chmod 600 .env
openssl rand -hex 16
```
The last command prints a random password made of letters and digits, like `9f2c1b7e...`. **Copy it into your password manager as "Stock Hub console password".** Then:

```bash
nano .env
```
Edit these three lines (use the arrow keys):
* `DOMAIN=stock.diacrown.com` (your real name, no `https://`)
* `ACME_EMAIL=you@yourmail.com`
* `HUB_ADMIN_PASSWORD=` then paste the random password right after the `=`

Save: **Ctrl+O**, **Enter**, then **Ctrl+X**. Leave `DATA_PATH` as it is.

### F2. The extra login in front of the console
```bash
sudo sh make-admin-login.sh
```
It asks for a username (press Enter for `admin`) and a password (at least 12 characters; typing is hidden). **Choose a different password from the console one** and save it in the password manager as "Stock Hub gate".

*You should see:* `Saved deploy/admin-auth.caddy (the password itself is not stored).`

You will now have **two** passwords for the console: the *gate* (browser pop-up) and the *hub* password. That is deliberate: an attacker would need both.

---

## Part G: start it (5 minutes)

```bash
cd ~/api-manager/deploy
sudo docker compose up -d --build
```
The first build downloads and builds things: 3 to 6 minutes. Then:

```bash
sudo docker compose ps
```
*You should see:* two rows, `hub` with status **Up ... (healthy)** and `caddy` with **Up**. (If `hub` shows `starting`, wait 30 seconds and run it again.)

```bash
sudo docker compose logs --tail 30 caddy
```
*You should see:* a line saying a certificate was **obtained** for your name. If it says it cannot, your DNS record (Part C) is not live yet: wait ten minutes and run `sudo docker compose restart caddy`.

Now open **`https://stock.diacrown.com/health`** in your browser. *You should see:* `{"ok":true}` with a padlock.

Then open **`https://stock.diacrown.com/admin/`**:
1. The browser pops up a login box: enter the **gate** username and password.
2. The hub's sign-in page appears: leave **Username** empty (you are the owner), type the **console password** from F1.

*You should see:* the Dashboard.

---

## Part H: secure the console on day one (10 minutes)

1. **Turn on two-factor login.** Sidebar > **Security** > type your password > **Set up**. Add the setup key in an authenticator app (choose *Enter a setup key*), type the first 6-digit code, and **save the 8 recovery codes** in your password manager.
2. **Add your team** (if you have staff). Sidebar > **Team & roles**. Type *your* password at the top, then add each person with the lowest role that does their job:

| Role | Can do |
|---|---|
| **admin** | Everything, including people, backups and the activity history (only *you*, the owner, can add or change other admins) |
| **manager** | Runs the hub: vendors, logins, pricing, feed, API keys, refresh, uploads |
| **uploader** | Looks at everything harmless and **uploads vendors' Excel/CSV stock files**, nothing else |
| **viewer** | Read-only |

   Tell each person their username and first password privately. Ask them to change it under **Security** and to turn on two-factor (essential for admins and managers).
3. **Create your first API key** (sidebar > API keys) and test the public feed from your own computer:

```bash
curl -H "x-api-key: YOUR_KEY" "https://stock.diacrown.com/api/stock?limit=2"
```

---

## Part I: bring your data over from the PC (10 minutes)

Skip this if you prefer to start fresh and re-enter each vendor's login in its **Credentials** tab.

1. **On the PC:** close the hub (so nothing is being written).
2. Download your server key: Lightsail > **Account** > **SSH keys** > download the default key for **Mumbai**. Save it as `C:\keys\LightsailDefaultKey.pem`.
3. On the PC, open PowerShell in your project folder (`diacrown-stock-feeds`) and run (replace `STATIC_IP`):

```powershell
ssh -i C:\keys\LightsailDefaultKey.pem ubuntu@STATIC_IP "mkdir -m 700 /tmp/stockhub-import"
scp -i C:\keys\LightsailDefaultKey.pem -r data suppliers .env ubuntu@STATIC_IP:/tmp/stockhub-import/
```
   (If PowerShell says the key file's permissions are too open, right-click the file > Properties > Security > keep only your own user.)
4. **On the server** (browser SSH):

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
   This moves vendor logins, vendor settings, markup, API keys and cached stock. The two-factor and console settings you made on the server in Part H live in the same folder: if your PC also had a `data/2fa.json` or `data/users.json`, they overwrite the server's, so re-check **Security** and **Team & roles** afterwards.

---

## Part J: finish and switch over

* **Tell vendors the new IP address** if they limit access by IP (give them the static IP).
* In the console open each vendor and press **Run auto-setup**; the Dashboard checklist shows what is left.
* For vendors with **no API** (Excel/CSV files): open the vendor, **Overview** > **Stock file** > choose the `.xlsx` or `.csv` > **Upload**. Each new file replaces the stock and records what is new / sold / repriced.
* Point your website at `https://stock.diacrown.com/api/...` instead of the PC.
* Only after everything works, switch the PC hub off for good.

---

## Part K: daily life

* **Daily file backup:** run `sudo crontab -e` (pick nano if asked) and add this line at the bottom:
  `30 2 * * * DATA_PATH=/srv/stockhub/data sh /home/ubuntu/api-manager/deploy/backup.sh`
  It keeps 14 copies in `/var/backups/stockhub` (root only; they contain your vendor logins). Lightsail snapshots (B4) back up the whole server as well.
* **Update to the newest version** (your data is untouched):

```bash
sudo sh ~/api-manager/deploy/update.sh
```
* **Look at the logs:** `cd ~/api-manager/deploy && sudo docker compose logs -f hub` (Ctrl+C to stop watching).
* **Restart:** `cd ~/api-manager/deploy && sudo docker compose restart`.
* **Lost phone *and* recovery codes?** Owner: `cd ~/api-manager/deploy && sudo docker compose exec hub node src/cli.js reset-2fa owner`. A team member: an admin presses **Reset 2FA** on the Team page. Everyone at once: the same command without `owner`. Then sign in with the password and set it up again.
* **Forgot a team member's password?** An admin presses **Reset password** on the Team page. (The owner password is the `HUB_ADMIN_PASSWORD` line in `deploy/.env`; after editing it run `sudo docker compose up -d`.)
* **Picture links:** the combined feed serves pictures from your own domain, so partners never see the vendor's website. Pictures are downloaded once and cached in `data/media` (about 1.5 GB at most, old ones expire after a week, not part of the daily backup).

### What protects you
The hub itself is never exposed directly (only Caddy on ports 80/443); https certificates renew themselves; firewall + fail2ban + automatic security updates; a gate login plus the hub login plus optional two-factor; roles so staff only get what they need; an activity log of who did what; vendor logins only on the server's disk.

### Do these too
MFA on AWS and GitHub; never use the AWS *root* user day to day; change the passwords and tokens that were shared in chat (Glow Star, Shree Krishna, Akarsh); keep SSH restricted to your IP.

---

## If something goes wrong

| What you see | What it means / what to do |
|---|---|
| `Permission denied (publickey)` on `git clone` | The deploy key was not added, or "Deploy keys" is on a different repository. Repeat D4. |
| Browser says "connection not private" or no padlock | The certificate is not issued yet. Check C (DNS), then `sudo docker compose logs --tail 50 caddy`; fix; `sudo docker compose restart caddy`. |
| `https://.../health` times out | Firewall: B3 must list HTTP and HTTPS. Also check `sudo docker compose ps`. |
| `hub` shows `unhealthy` or keeps restarting | `sudo docker compose logs --tail 80 hub` and send me the last lines. The usual cause is a typo in `deploy/.env` (a `$` or `#` in the password). |
| `variable is not set` when starting | `deploy/.env` is missing `DOMAIN`, `ACME_EMAIL` or `HUB_ADMIN_PASSWORD` (F1). |
| `admin-auth.caddy: no such file` | Run F2 (`sudo sh make-admin-login.sh`) before starting. |
| Vendor says "not allowed" / 403 | They restrict by IP: give them the **static IP** from B2. |
| Cannot sign in to the hub (gate works) | Use the *hub* console password from F1; leave Username empty unless you are a team member. |
| Console says "Your role (...) is not allowed to do that" | That is the role system working: ask an admin for a higher role. |

---

## Growing 10x

* **Reads (your website and partners):** one small server handles a very large number of calls to `/api/stock` because answers are built from memory. If you ever need more, put a CDN (CloudFront or Cloudflare) in front, but only with the **`x-api-key` header included in the cache key** (otherwise a cached answer for one key is handed to everyone, including people without a key). Picture links (`/api/media/...`) may be cached freely.
* **Size:** Lightsail > Manage > **Change plan** to 4 GB / 8 GB when memory use grows (watch `sudo docker stats`).
* **Stock volume:** the hub keeps each vendor's list in memory. That is fine for a few hundred thousand stones in total; beyond that we move the stock into a database (PostgreSQL) and run the refresh as a separate worker.
* **Safety:** when you outgrow Lightsail, the same Docker setup moves to EC2 / ECS with an Application Load Balancer; nothing else changes.
