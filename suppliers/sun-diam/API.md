# Sun Diam (DTrade / Silver Technologies) - stock API

| | |
|---|---|
| Protocol | REST over HTTP (plain `http://`) - all replies are JSON |
| Base address | `http://122.179.139.79:9393` (the document writes it without `http://`; its code samples say `localhost:3515`, which are placeholders) |
| Login | username + password -> a bearer token (OAuth "password" grant), valid about 3 days |
| Credentials | `SUN_DIAM_USERNAME`, `SUN_DIAM_PASSWORD` (set on the **Credentials** tab - never stored in these files) |
| Rate limit | none stated |
| Source document | `source/DTrade_SUN_StockList_API.pdf` |

## How it works

1. **Get a token** - `POST /token`, body `application/x-www-form-urlencoded`:
   `username=<user>&password=<password>&grant_type=password`
   Reply: `{"access_token":"...","token_type":"bearer","expires_in":259199}` (seconds, about 3 days).
2. **Get the stock** - `GET /api/DToW/StockList?dt=<date>` with header `Authorization: Bearer <access_token>`.
   Reply: a JSON list, one object per stone (the document's sample reply is about 880 KB).

The hub does both steps on every refresh, so token expiry never matters.

## The `dt` date

The call needs a date, `dt` (examples: `2021-09-11 09:41:00`, `2021-05-01`). The sample rows carry a `WEB_DATE` later than `dt`, so it most likely means "stock added or changed since this date". The hub sends `2000-01-01 00:00:00` to get everything. **Not confirmed by the vendor** - if the list is empty or short, ask Sun Diam what `dt` does.

## Fields seen in the document (first lines of one stone only)

| Vendor field | Meaning | Suggested hub name |
|---|---|---|
| `RowNo` | row number | - |
| `WEB_DATE` | when the stone was published | - |
| `StnStatus` | status text (e.g. `Jangad`) | `status` |
| `PacketNo` | packet / stock number | `stockId` |
| `Cts` | carat weight | `carat` |
| `S_CODE`, `Shape` | shape code / name | `shape` (name) |
| `C_CODE`, `Color` | colour code / name | `color` |
| `Q_CODE`, `Purity` | clarity code / name | `clarity` |
| `CT_CODE`, `Cut` | cut code / name | `cut` |

The rest of the stone (polish, symmetry, lab, certificate, price ...) is not visible in the document. Run **auto-setup**, then check the **Field mapping** tab - especially which column is the price (net vs list) - before turning on a markup on the Pricing page.

## Open questions for the vendor

1. What does `dt` filter on, and which value returns the full stock?
2. Is there an https address? (Login and token are sent in clear text over http.)
3. Which price column is the net price, and is it per carat or total?
4. Is there a limit on how often the stock call may be made?
