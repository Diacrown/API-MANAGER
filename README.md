# Diacrown Stock Hub

One app to manage every vendor stock API. Each vendor is a folder (config + API documentation + the vendor's original document); a browser **admin console** manages them; a single **public API** serves all of them to your website in the same JSON shape.

```
Vendor (SOAP/…)  ──►  Diacrown Stock Hub  ──►  your website / partners
 akarshexports.com      /admin  (you manage)     GET /api/stock/<vendor>  + x-api-key
                        cache · mapping · keys
```

## Open it — no npm, no terminal
Install [Node.js LTS](https://nodejs.org/en/download) once, then **double-click**:

| Your computer | Double-click |
|---|---|
| Windows | `Start Stock Hub.bat` |
| macOS | `Start Stock Hub.command` (if it won't open: right-click → Open) |
| Linux | `start.sh` |

The first time it installs its components (about a minute), starts the hub and opens **http://localhost:8787/admin/** in your browser. The browser asks you to **choose an admin password** (only possible from this computer). After that it is just sign-in.

* Keep the black window open while you use it — closing it stops the hub. Double-clicking again while it runs just reopens the browser.
* **Desktop icon (Windows):** double-click `scripts\windows\create-desktop-shortcut.bat` once. It puts a blue diamond **Diacrown Stock Hub** icon on your Desktop and in the Start menu (right-click it → *Pin to taskbar*). Clicking the icon starts the hub in the background if it is not running (no black window) and opens the console in its own window. `scripts\windows\stop-hub.bat` stops the background hub. Run the shortcut script again if you move the folder. *Not yet tested on Windows.*
* **Start automatically at sign-in (Windows):** double-click `scripts\windows\install-autostart.bat` (undo with `remove-autostart.bat`). *Not yet tested on Windows.*
* **Always on, for your website and partners:** run it on a server instead — see "Putting it online" below. Then there is nothing to start.

Developers: `npm start` does the same as the launchers; `npm run demo` runs the console against fake vendors (password `demo`).

Everything below is done **in the console**. Pages: **Dashboard**, **Combined feed** (merge settings and public supplier names), **Pricing & markup** (percent, per-carat or tiered, minimum margin, rounding), **API keys**, **Auto-refresh & alerts**, **Activity log**.

## What you do in the console

When you open the console, the **Dashboard** lists every vendor with its own **setup checklist** (also shown at the top of each vendor's Overview page). "Credentials entered" and "vendor live" tick themselves; tick the other steps by hand (remembered in your browser). The steps live in each vendor's `supplier.json` under `setup`, so a new vendor can carry its own.

| Step | Where | What happens |
|---|---|---|
| 1. Add a vendor | **Add vendor** | choose **SOAP** or **REST**, then name + URL (+ method name for SOAP, auth type for REST) |
| 2. Enter logins | vendor → **Credentials** | write-only; stored in `.env` (0600), never displayed again |
| 3. **Run auto-setup** | vendor → **Overview** | SOAP: tests reachability, reads the WSDL and fixes SOAP names. REST: fetches every page. Both: tries every saved login (incl. alternates), detects XML/JSON/CSV and fields, suggests a field mapping, warns if the list looks like a single page, marks the vendor **live** |
| 4. Review mapping | **Field mapping** | rename vendor columns to your standard names; applies instantly |
| 5. Set your markup | **Pricing & markup** | one **global** markup (percent, or dollars per carat) for every vendor, plus an optional **own markup per vendor**. Added to price per carat and total; the website only ever receives marked-up prices. The vendor's own prices stay untouched in the saved data, and a change applies instantly |
| 6. Create an API key | **API keys** | can be shown again later (asks for your admin password); optionally limited to chosen vendors |
| 7. Copy the live links | vendor → **Overview** | URLs + curl/JS snippets, ready to paste |

Other tabs: **Connection** (all settings; SOAP: read WSDL · REST: auth, URL parameters, headers, body, pagination; archive vendor) · **Data** (search, page, refresh, export CSV) · **Console** (sandboxed test client: sends the real SOAP call server-side with secrets masked, shows request, raw response and parsed fields) · **Docs** (view/edit the vendor's `API.md`) · **Activity log**.

## Supported vendor types
| Type | Covers |
|---|---|
| **SOAP 1.1** | .NET `.asmx` web services (e.g. Akarsh). WSDL is read automatically. |
| **File upload** | vendors with no API: you upload the **Excel (.xlsx) or CSV** file they send (older `.xls`: *Save As → .xlsx* first; for a workbook with several sheets the first visible one is read, or type the sheet name). Each upload (up to 15 MB, roughly 150,000 stones) replaces the stock and records new / sold / repriced stones. |
| **REST / HTTP** | any URL that returns **JSON, XML or CSV** (including plain CSV/XML file downloads). Auth: none · Bearer token · Basic (user + password) · API key in a header · API key in the URL · **log in first, then use the token it returns** (e.g. Ankit Gems) · **login inside the URL path**, like `…/GetInventory/{username}/{password}` (e.g. Glow Star). GET or POST (JSON or form body). Pagination: **page number**, **offset**, or **next link / cursor** in the response; page numbers can go in the URL or inside a JSON body (`{"data":{"page":2}}`). A per-vendor **request limit** ("one request every 5 minutes") is enforced by the hub. |

Not covered yet: FTP/SFTP drops, full OAuth2 flows (refresh tokens etc.; a simple "log in, get a token" call *is* covered), GraphQL. REST safety rules: redirects to a *different host* and next-links pointing elsewhere are refused (so credentials never leak), a vendor that ignores the page parameter cannot loop forever, and there is a max-pages cap (default 100).

## Public API (what your website calls)
Prices in every response already include your markup (see **Pricing & markup**); the markup itself is never revealed. Prices are in US dollars unless the request says `?currency=` (see Currencies below). Map each vendor's price columns to `pricePerCarat` / `totalPrice` so the markup can be added. If a markup is set but those columns are not mapped (or the pricing file is damaged), that vendor's feed answers 503 instead of going out at cost. Other price-looking columns (for example a cost-price column) are flagged on the Pricing page and can be hidden with one click. Send `x-api-key: <key>` (or `Authorization: Bearer <key>`).

| Endpoint | Returns |
|---|---|
| `GET /api/suppliers` | vendors, status, last fetch |
| `GET /api/suppliers/:id` | one vendor |
| `GET /api/stock/:id?limit=100&offset=0&refresh=1` | `{ supplier, fetchedAt, count, cache: hit\|miss\|stale, fields, items[] }` (`limit` ≤ 1000) |
| `GET /api/stock?shape=Round&color=D-F&clarity=IF-VS2&carat_min=1&price_max=20000&sort=ppc&limit=100` | **the combined feed**: every live vendor merged into one cleaned, de-duplicated list under neutral supplier names. Many more filters in `/api/docs` |
| `GET /api/changes?since=2025-01-01&type=added\|removed\|repriced` | new / sold / repriced stones (30 days kept) |
| `GET /api/openapi.json`, `GET /api/docs` | machine-readable and human-readable API documentation (public; no vendor information) |
| `GET /health` | `{ ok: true }` |

Keys can be **combined feed only** (tick the box when creating a key): they can use `/api/stock` and `/api/changes` but never see vendor names or per-vendor lists. Use that kind for your website and partners. Each key is limited to `API_RATE_LIMIT_PER_MINUTE` requests a minute (default 300; `0` turns it off).

Call it from your site's **server side** (or a serverless function); keep the key out of browser code. The hub caches each vendor (default 15 min), shares one upstream call between simultaneous requests, and serves the last good data if the vendor is down (`cache: "stale"`). Paused/retired vendors return 503.

## Putting it online (so the links are live)
**Recommended:** follow [docs/DEPLOY_AWS.md](docs/DEPLOY_AWS.md) (small Amazon Lightsail server in Mumbai, https, a second login in front of the console, backups, one-command updates). The files are in `deploy/`.

The hub must run somewhere that can reach the vendors and keeps a disk (it stores vendors, secrets, cache and keys). A small VPS, Render, Fly.io or Railway all work.

**Docker** (image provided, not yet built/tested by the author — the build sandbox had no Docker daemon):
```bash
docker build -t diacrown-stock-hub .
docker run -d --name stock-hub -p 8787:8787 -v stockhub-data:/data diacrown-stock-hub
docker logs stock-hub     # shows the generated admin password on first start
```
or without Docker: `HOST=0.0.0.0 PORT=8787 npm start` under systemd/pm2. Then:
1. **Put HTTPS in front** (Caddy, nginx, or your host's built-in TLS). The admin password and API keys must not travel over plain http.
2. Set `PUBLIC_BASE_URL=https://stock.yourdomain.com` so the console shows the right links.
3. Set `ALLOWED_ORIGINS` only if a browser on your site calls the hub directly.

## Settings (`.env` / environment)
| Variable | Meaning |
|---|---|
| `ADMIN_PASSWORD` | console password. If empty, you choose it in the browser on first visit (only from the same computer); when `HOST` is not local or `PUBLIC_BASE_URL` is set, one is generated and printed at start instead. Set it explicitly behind a proxy |
| `DIACROWN_API_KEY` | optional single legacy API key (normally create scoped keys in the console) |
| `COOKIE_SECURE` | `1` forces the Secure flag on the login cookie (automatic when `PUBLIC_BASE_URL` starts with `https:`) |
| `KEY_VAULT_SECRET` | optional long random text that protects the stored copies of API keys (keep it outside `data/`) |
| `TRUST_PROXY` | `1` = trust `X-Forwarded-For` for the login throttle (only behind your own reverse proxy) |
| `PUBLIC_BASE_URL` | public address shown in links |
| `ALLOWED_ORIGINS` | CORS allow-list for the public API (comma-separated) |
| `API_RATE_LIMIT_PER_MINUTE` | requests per key per minute on the public API (default 300, `0` = no limit) |
| `ALERT_WEBHOOK_URL` | where alerts are posted (https, public address only). Set from **Auto-refresh & alerts**, write-only |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | alternative alert channel (also set from the console) |
| `HOST` / `PORT` | bind address (default `127.0.0.1:8787`) |
| `DATA_DIR`, `SUPPLIERS_DIR`, `ENV_FILE` | where data, vendor folders and secrets live |
| `<VENDOR>_USERNAME` … | per-vendor secrets, names declared in each `supplier.json` |

## Layout
```
suppliers/<id>/{supplier.json, API.md, source/}   one folder per vendor (no secrets)
suppliers/_template/                              copy for new vendors by hand
suppliers/_archive/                               archived vendors
src/   soap · rest · parse · mapping · hub (registry, cache, auto-setup) · admin API · server · CLI
public/  the console (plain JS, no build)
data/    snapshots + api-keys.json (git-ignored)
```
CLI equivalents still exist: `node src/cli.js list | inspect <id> | fetch <id> [--raw] | docs`.

## Security notes
* Console: password login, 12 h signed HttpOnly SameSite=Strict cookie, 5-failure/15-min lockout, CSRF header on every write, strict CSP, no inline scripts.
* Secrets are write-only through the UI and never appear in API responses, logs or the test console.
* API keys are checked against a SHA-256 hash. An encrypted copy (AES-256-GCM) is also kept so you can click **Show key** later; it asks for your admin password again. The encryption secret is a file beside the key list (`data/api-keys.json.secret`, owner-only, never committed) - anyone who copies the whole `data/` folder could read the keys, so treat backups of it like `.env`. For stronger protection set `KEY_VAULT_SECRET` (any long random text, kept outside `data/`). If you change or lose it, old keys can no longer be shown - create new ones.
* The console can call any URL you configure for a vendor — keep the admin password private.
* First-time password setup is accepted only from the same computer (loopback, no proxy headers) and only while no password exists; on a server (`HOST` other than localhost) a password is generated instead.
* Every change in the console and every sign-in attempt is kept in `data/audit.log` (shown under **Activity log → Who did what**; bodies and passwords are never recorded). Every vendor-settings change keeps the previous version (last 30) and can be restored from the vendor's Overview page. **Activity log → Download settings backup** gives a file with vendors, docs, pricing and alert settings (never passwords or keys).
* Alert webhooks must be https to a public address; the connection itself refuses private addresses (DNS-rebinding safe) and never follows redirects.
* **Two-factor login** (console → Security): authenticator-app codes (TOTP) plus 8 single-use recovery codes. The app secret is encrypted on disk, recovery codes are stored only as hashes, each code works once, and wrong codes are throttled per address and overall. Lost both phone and codes: `node src/cli.js reset-2fa` on the server (a running hub notices at once). If the 2FA file is damaged, or its key (`data/2fa.json.secret`, or `KEY_VAULT_SECRET` if you set one) is lost or changed, sign-in is blocked rather than silently falling back to password-only; recovery codes still work when only the key is lost, otherwise run `reset-2fa`.
* **Picture proxy** (Combined feed → Pictures, videos and certificates): picture links in `/api/stock` and `/api/changes` point at `/api/media/...` on your own address (signed, so they cannot be forged or used as an open proxy; they need no API key so they work in `<img>` tags). The hub downloads from public internet addresses only, accepts only real picture / video / PDF files, caches them on disk and never reveals the vendor. Web-page style video and certificate links cannot be proxied and stay direct. If the proxy cannot start, picture links are left out of the feed instead of falling back to the vendor's address.
* **Team & roles** (console → Team & roles, owner and admins only): everyone gets their own sign-in. **admin** (everything), **manager** (runs the hub, no people / backups / activity history / showing full API keys), **uploader** (looks and uploads vendors' stock files), **viewer** (read-only). The owner login (the `ADMIN_PASSWORD`) always exists and cannot be removed; **only the owner can add, change or remove administrators**, and nobody can change their own role or reset their own password/2FA through the Team page (they use Security). Failed sign-ins are limited per address and per account (an account under attack still lets its owner in from an address they have signed in from before), and a person can start at most 120 sessions an hour from one address. Passwords are stored as salted scrypt hashes (min. 12 characters); changing someone's role or password signs them out at once; each person has their own two-factor setup; every change is recorded with the person's name in the activity history. All role rules live in one table (`src/roles.js`) that is checked before any admin route runs.
* **Currencies** (console → Pricing & markup → Currencies): the hub works in US dollars. A vendor that quotes in INR, EUR ... is converted to dollars first and your markup is added afterwards (so "$5 per carat" is always dollars). Your website can ask for any currency with `?currency=INR` on `/api/stock`, `/api/changes` and `/api/stock/<vendor>`: prices are converted, price filters mean that currency, and the answer says the currency and rate used. Rates come from the European Central Bank (via frankfurter.dev, switched on in the console, refreshed about every 6 hours) and/or rates you type in, which always win. A rate that jumps more than 30% at once is not accepted without confirmation, and a missing or too-old (5 days) automatic rate **pauses** whatever needs it instead of guessing; you get an alert if you have alert channels set up. Not built: a conversion fee/margin on rates (use the markup for that).
* Tests: `npm test` (about 225 tests against mock SOAP and REST vendors).

