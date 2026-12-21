# Ankit Gems – Stock API

| | |
|---|---|
| Supplier id | `ankit-gems` |
| Protocol | REST / JSON over **https**, two-step login (token) |
| Login endpoint | `POST https://agsoftbackend.ankitgems.com/api/client/v1/auth/login` |
| Stock endpoint | `POST https://agsoftbackend.ankitgems.com/api/client/v1/stocks/stockDetailClient` |
| Auth | log in with username + password → token → `Authorization: Bearer <token>` |
| Credentials live in | `.env` → `ANKIT_GEMS_USERNAME`, `ANKIT_GEMS_PASSWORD` (set on the **Credentials** tab; never written into this file) |
| Status | **unverified** – documented by the supplier, not yet called from Diacrown |
| Original supplier document | `source/Ag_Client_API_guid_Doc.pdf` |

## How the supplier's API works

1. **Get a token.** `POST` the login to the login endpoint:

```json
{ "data": { "userName": "<your user name>", "password": "<your password>" } }
```

   Success reply (token inside `data.token`):

```json
{ "success": true, "statusCode": 200, "data": { "token": "<auth-token>", "userDetails": { } }, "message": "Congratulations! You have successfully logged in." }
```

2. **Ask for the stock.** `POST` to the stock endpoint with the header `Authorization: Bearer <auth-token>` and `Content-Type: application/json`.

   Without paging (everything):

```json
{ "data": { } }
```

   With paging (optional – the supplier says to remove the keys if you do not want them):

```json
{ "data": { "page": 10, "limit": 50 } }
```

   Success reply: `{ "success": true, "statusCode": 200, "data": { … } }`

   Refused (bad or missing token): `{ "success": false, "statusCode": 404, "message": "You are not allowed to perform this action!" }`

The supplier's document does **not** show the layout of the `data` object in the stock reply (list of stones, or an object holding a list).

## How the hub is set up for it

| Setting (Connection tab) | Value |
|---|---|
| Method / body | `POST`, JSON, fixed JSON `{"data":{}}` |
| Authentication | **Log in first, then use the token it returns** – login URL above, login fields `data.userName` / `data.password` (secret), token at `data.token` |
| Pagination | **off** to begin with (the supplier's un-paged request) |
| Cache | 15 minutes |

The hub logs in **once per refresh**, reuses the token for every page, and never stores the token. If the login is rejected the activity log shows the supplier's message (for example "Invalid credentials").

### If the supplier returns the list in pages

Auto-setup warns when the count equals a typical page size (50, 100, 500 …). Then on the Connection tab set Pagination to **Page number**, *Send page numbers in* = **The JSON body**, page parameter `data.page`, page-size parameter `data.limit`, items per page e.g. `500`.

## Fields returned (from the supplier's document)

| Supplier column | JSON key | Meaning | Suggested Diacrown name |
|---|---|---|---|
| SRNO | `srNo` | serial number | – |
| STK_IDN | `FinishNo` | stone id | `stockId` |
| PACKETCODE | `packetNo` | packet code | – |
| STATUS | `status` | availability (e.g. `MKAV`) | `status` |
| DIAMONDIMG | `diamondImage` | diamond image URL | `imageUrl` |
| CERTIMG | `certificateImage` | certificate image URL | `certificateUrl` |
| HRTIMG / PLOTIMG / ARRIMG | `heartImage` / `plotImage` / `arrowImage` | heart / plotting / arrow images | – |
| VIDEOS | `video` | video link | `videoUrl` |
| SHAPE | `shape` | shape | `shape` |
| CRTVVT | `carat` | carat | `carat` |
| COL | `color` | colour | `color` |
| CLR | `clarity` | clarity | `clarity` |
| RTE | `price` | rate (see note) | `pricePerCarat` |
| CUT / POL / SYM | `cut` / `polish` / `symmetry` | finish | same |
| FLOURESCENCE | `fluorescence` | fluorescence | `fluorescence` |
| NATTS | `natts` | black inclusion | – |
| COL-SHADE / MILKY | `shade` / `milky` | shade / milky | – |
| LN / WD | `length` / `width` | length, width (mm) | `length` / `width` |
| DIA_MN / DIA_MX | `diameterMax` / `diameterMin` | diameters (the supplier's labels look swapped) | – |
| DPL | `depthPer` | total depth % | `depthPct` |
| TBL | `tablePer` | table % | `tablePct` |
| HT | `depth` | height in **mm** | `depth` |
| LW | `ratio` | length/width ratio | `ratio` |
| LAB | `lab` | lab | `lab` |
| CERT_NO | `certificateNo` | report number | `certificateNo` |
| LOC | `location` | location | `location` |
| KTSVIEW | `keyToSymbol` | key to symbols | `keyToSymbols` |
| COMMENT | `comments` | comments | `comments` |
| GIRDLE | `girdle` | girdle | `girdle` |
| INS | `inscription` | inscription number | `inscription` |
| CA / CH | `crownAvg` / `crownHeight` | crown angle / height | `crownAngle` / `crownHeight` |
| PA / PD | `pavilionAngle` / `pavillionDepth` | pavilion angle / depth | `pavilionAngle` / `pavilionDepth` |

**Notes**

* `price` is called "Rate" by the supplier. The document does not say whether it is a **list (Rap) price or a net price**, nor whether it is per carat or total. Check a few stones against a price you know before showing it to customers.
* The supplier's sample key for the stone id is spelled `FinishNo`; the live reply may differ in capitalisation – the hub's auto-mapping ignores case.
* Auto-setup suggests the mapping in the right-hand column; review it on the **Field mapping** tab.

## Getting it live (on your PC)

1. Open the console → **Ankit Gems → Credentials** and enter the username and password the supplier gave you.
2. **Overview → Run auto-setup.** Green steps and "N items cached" mean it works.
3. If it fails, the **Log in** line shows the supplier's message. "Login rejected" = wrong credentials or account not enabled; "no token was found" = the token is not at `data.token` (change *Where the token is in the reply*).
4. Review **Field mapping**, then use the live links on the Overview tab.

## Change log

* Added from the supplier's *Client API guide* (REST, bearer token). Credentials not yet supplied; never call the supplier's login more often than needed.
