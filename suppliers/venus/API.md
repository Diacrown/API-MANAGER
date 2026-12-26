# Venus Jewel – Data Exchange API (v2.4)

| | |
|---|---|
| Supplier id | `venus` |
| Protocol | REST / HTTP, **login first, then fetch with a token** |
| Address saved now | `http://testapi.evenusjewel.com/` – Venus's **TEST** address (points to a backup/test database; plain **http**) |
| Login | `POST /api/login` with JSON `{"User_Name": "...", "Password": "..."}` → `Token_Id` (valid 60 minutes) |
| Stock | `GET /api/GetStock` with headers `Authorization: <Token_Id>` and `api_version: 1` |
| Credentials live in | `.env` → `VENUS_USERNAME`, `VENUS_PASSWORD` (set on the **Credentials** tab; never written into this file) |
| Status | **unverified** – documented by Venus, not yet called from Diacrown |
| Original supplier document | `source/Venus_API_v2.4.docx` |

## How the supplier's API works

1. **Login** – `POST api/login`, body `{"User_Name":"…","Password":"…"}`. The reply has `Token_Id`, `Status`, `Session_Time_out` and `Status_Cd`. The token expires after 60 minutes of inactivity; a later call that answers `"status_message": "Unauthorized"` needs a new login. (The hub logs in once per refresh, so this never matters.)
2. **GetStock** – `GET api/GetStock`, headers `Authorization: <token>` and `api_version: 1`. Real-time inventory:

```json
{ "Status": { "status_code": 200, "status_message": null },
  "data": [ { "packet no.": 75120089, "lab": "GIA", "shape": "EM", "carats": 1.21, "price/cts": 3925, "rap %": "-43.9",
              "clarity": "VS2", "color": "E", "cut": "VG+", "pol": "EX", "sym": "VG", "fluro": null, "depth %": "67.1",
              "table %": "65.0", "measurement": "7.67 x 5.07 x 3.40", "l:w": "1.513", "polished": "https://…/x.JPG", "video": "https://…/x.HTML" } ] }
```

3. **Write actions – NOT used by the hub.** `ReserveStone` (holds a stone: 10 minutes under USD 20,000, 72 hours above), `ReleaseStone`, `BuyStone` (needs `api_version: 2`), `MemoStone` and `ReleaseMemoStone`. They change Venus's data, and the hub is read-only.

## How the hub is set up for it

| Setting (Connection tab) | Value |
|---|---|
| Endpoint URL | `http://testapi.evenusjewel.com/api/GetStock` |
| Login | URL `http://testapi.evenusjewel.com/api/login`, JSON body, fields `User_Name` → `VENUS_USERNAME`, `Password` → `VENUS_PASSWORD` |
| Token | read from `Token_Id`, sent as header `Authorization` with **no prefix** |
| Extra header | `api_version: 1` |
| Stones are read from | `data` |
| Cache | 15 minutes |

## Field mapping (saved in `supplier.json`)

| Venus column | Diacrown field | Note |
|---|---|---|
| `packet no.` | `stockId` | |
| `carats` | `carat` | |
| `price/cts` | `pricePerCarat` | treated as the **net** price per carat (from Venus's sample: 3925 ÷ (1 − 0.439) ≈ 6996, a normal Rap price). **Confirm with Venus.** |
| `rap %` | `discount` | negative = below Rap |
| `pol` / `sym` | `polish` / `symmetry` | |
| `fluro` | `fluorescence` | the grade, e.g. Med |
| `fluorescence` | `fluorescenceImage` | Venus's own column of this name is a **picture link** |
| `depth %` / `table %` | `depthPct` / `tablePct` | |
| `measurement` / `l:w` | `measurements` / `ratio` | |
| `polished` / `video` | `imageUrl` / `videoUrl` | |

Everything else (`lab`, `shape`, `color`, `clarity`, `cut`, `color shade`, `fl. col`, inclusion columns, plot and ASET links…) keeps Venus's own name.

## Before going live

* The saved address is the **test** database. Ask Venus for the live address and for **https**, then change the Endpoint and Login URLs.
* If Venus answers `401 Unauthorized`, open the Connection tab and set the token prefix to `Bearer `.
* Change the password that was shared in chat once the live one is issued.
