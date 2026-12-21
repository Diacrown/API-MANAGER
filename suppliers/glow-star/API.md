# Glow Star – Stock API (Channel Partner API)

| | |
|---|---|
| Supplier id | `glow-star` |
| Protocol | REST / HTTP over **https**, login **inside the URL path** |
| Stock endpoint (JSON) | `GET https://channelpartnerapi.azurewebsites.net/api/ChannelPartner/GetInventory/{username}/{password}` |
| Stock endpoint (CSV file) | `GET https://channelpartnerapi.azurewebsites.net/api/ChannelPartner/DownloadInventoryFile/{username}/{password}` |
| Hold stones (write action – **not used by the hub**) | `POST https://channelpartnerapi.azurewebsites.net/api/ChannelPartner/SetHold` |
| Auth | username and password as the last two parts of the address |
| **Rate limit** | **one request every five minutes** (supplier's rule) |
| Credentials live in | `.env` → `GLOW_STAR_USERNAME`, `GLOW_STAR_PASSWORD` (set on the **Credentials** tab; never written into this file) |
| Status | **unverified** – documented by the supplier, not yet called from Diacrown |
| Original supplier documents | `source/Glow_Star_API_Info_JSON.pdf`, `source/Glow_Star_API_Info_CSV.pdf` |

## How the supplier's API works

**GetInventory** – `GET` with your user name and password in the path. The reply is a JSON array, one object per stone:

```json
[ { "Loat_NO": "AKP-121", "Status": "Available", "Shape": "ROUND", "Weight": 0.49, "Color": "L", "Clarity": "SI2",
    "Cut": "VG", "Polish": "EX", "Symmetry": "GD", "Fluorescence": "NON", "Length": 5.11, "Width": 5.09, "Depth": 3.10,
    "TotalDepth": 60.80, "Table": 59.00, "Discount": -41.00, "Rap": 1100.00, "Lab": "GIA", "CertiNo": "7351372393",
    "Dcaret": 649.00, "NetDollar": 318.01, "Location": "HK", "IMG_URL": "…", "VID_URL": "…", "CERTI_URL": "…" } ]
```

> The supplier warns: **the API allows one request every five minutes.**

**DownloadInventoryFile** – the same inventory as a downloadable file (CSV). The hub detects CSV automatically; to use it, change the *Endpoint URL* on the Connection tab to the CSV address above.

**SetHold** – `POST` `{ "userName", "password", "request": "SetHold", "stones": ["2336570743", …] }` → `{ "success": [ids held], "failed": [ids refused] }`. It changes the supplier's data (puts stones on hold). The Stock Hub only **reads** stock, so it deliberately does not call this.

## How the hub is set up for it

| Setting (Connection tab) | Value |
|---|---|
| Endpoint URL | `…/GetInventory/{username}/{password}` |
| Credentials in the URL path | `username` → `GLOW_STAR_USERNAME`, `password` → `GLOW_STAR_PASSWORD` (URL-encoded automatically, so characters such as `@` or `/` in a password are safe) |
| Minimum seconds between requests | **300** – the hub refuses a refresh that would break the supplier's rule and keeps serving the cached list |
| Cache | 30 minutes |

Because of the rate limit:

* Click **Run auto-setup** **once**, then wait five minutes before using **Refresh** or the Console test call.
* A wrong password still counts as a request – fix the credentials and wait five minutes.
* After a restart the hub remembers the last fetch time from its saved snapshot.

## Fields returned (from the supplier's document)

| Supplier field | Meaning | Suggested Diacrown name |
|---|---|---|
| `Loat_NO` (sic) | lot / stock number | `stockId` |
| `Status` | availability | `status` |
| `Shape` | shape | `shape` |
| `Weight` | carat | `carat` |
| `Color` / `Clarity` | colour / clarity | `color` / `clarity` |
| `Cut` / `Polish` / `Symmetry` | finish | same |
| `Fluorescence` | fluorescence | `fluorescence` |
| `Length` / `Width` | mm | `length` / `width` |
| `Depth` | height in **mm** | `depth` |
| `TotalDepth` | total depth **%** | `depthPct` |
| `Table` | table % | `tablePct` |
| `Rap` | Rapaport list price per carat | `rapPrice` |
| `Discount` | discount to Rap (negative = below Rap) | `discount` |
| `Dcaret` | **net price per carat** (`Rap × (1 + Discount/100)`; sample: 1100 × 0.59 = 649) | `pricePerCarat` |
| `NetDollar` | **net total** (`Dcaret × Weight`; sample: 649 × 0.49 = 318.01) | `totalPrice` |
| `Lab` / `CertiNo` | lab / report number | `lab` / `certificateNo` |
| `Inscription` | inscription | `inscription` |
| `CrownAngle` / `CrownHeight` | crown | same |
| `PavAngle` / `PavDepth` | pavilion | `pavilionAngle` / `pavilionDepth` |
| `Girdle`, `GirdlePerc`, `GirdleCondition`, `Culet` | girdle, culet | `girdle` … |
| `KeytoSymbols` | key to symbols | `keyToSymbols` |
| `Natts`, `CenterBlack`, `SideBlack`, `Shade`, `Milky`, `Brown`, `Green`, `EyeClean`, `HNA` | inclusion / colour details | – |
| `OpenTable/Crown/Girdle/Pavilion`, `NaturalOn…`, `EFOC`, `EFOP`, `Bowtie`, `StarLength`, `LowerHalf` | surface features | – |
| `Location` | location (e.g. `HK`) | `location` |
| `IMG_URL` / `VID_URL` / `CERTI_URL` | image, 360° video, certificate links | `imageUrl` / `videoUrl` / `certificateUrl` |
| `Comment` | comments | `comments` |

Many fields are `null` when unknown. Auto-setup suggests the mapping in the right-hand column; review it on the **Field mapping** tab.

## Getting it live (on your PC)

1. Open the console → **Glow Star → Credentials** and enter the user name and password the supplier gave you.
2. **Overview → Run auto-setup – once.** Green steps and "N items cached" mean it works.
3. If it fails, read the **Log in** line: "HTTP 401" = wrong user/password or not enabled; "rate limited" / "allows only one request every 5 minutes" = wait and try once more.
4. Review **Field mapping**, then use the live links on the Overview tab.

## Change log

* Added from the supplier's JSON and CSV API documents. Credentials are stored only in `.env`, never in this file.
