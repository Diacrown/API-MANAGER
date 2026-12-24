# Paladiya (PB.prolanceit.in) - stock API

| | |
|---|---|
| Protocol | REST over HTTP (plain `http://`, no https address given) |
| Login | An **API key** is exchanged for a **token** that lasts 24 hours |
| Credential | `PALADIYA_API_KEY` (set on the vendor's **Credentials** tab - it is never stored in these files) |
| Rate limit | none stated |
| Source document | `source/Stock_API_Instructions_28072022.txt` |

## How it works

1. **Get a token** - `GET http://PB.prolanceit.in/api/user/token` with request header `apiKey: <your key>`.
   The reply is XML:
   ```xml
   <Response>
     <Message/>            <!-- text only when the request failed -->
     <Status>200</Status>
     <Token>...</Token>    <!-- valid for 24 hours -->
   </Response>
   ```
2. **Get the stones** - `GET http://PB.prolanceit.in/api/stones` with request header `token: <token from step 1>`.
   The reply is a JSON list of stones, one object per stone.

The hub does both steps on every refresh (one login, then the list), so token expiry never matters. Settings: Connection tab -> Authentication -> "Log in first, then use the token it returns", sent as a **request header (GET)**, token found at `Response.Token`, sent in header `token` with no prefix.

## Fields (as the vendor sends them)

| Vendor field | Meaning | Suggested hub name |
|---|---|---|
| `Stock #` | stock number | `stockId` |
| `Availability` | availability code (e.g. `G`) | `status` |
| `Shape`, `Color`, `Clarity` | 4C basics | `shape`, `color`, `clarity` |
| `Weight` | carat weight | `carat` |
| `Cut Grade`, `Polish`, `Symmetry` | finish grades | `cut`, `polish`, `symmetry` |
| `Fluorescence Intensity` / `Fluorescence Color` | fluorescence | `fluorescence` / (as is) |
| `Measurements`, `Length`, `Width`, `Height` | size in mm | `measurements`, `length`, `width`, `depth` |
| `Lab`, `Certificate #`, `CertificateLink` | certificate | `lab`, `certificateNo`, `certificateUrl` |
| `Rapprice` | Rapaport list price per carat | `rapPrice` |
| `RapNetPrice` | **net price per carat** (what you pay) | `pricePerCarat` |
| `Rapnet Discount %` | discount to list (e.g. `42.50`) | `discount` |
| `Depth %`, `Table %` | proportions in percent | `depthPct`, `tablePct` |
| `Crown Height`, `Crown Angle`, `Pavilion Angle`, `Pavilion Depth` | proportions | same names in camelCase |
| `Laser Inscription`, `Cert Comment`, `Member Comments` | text | `inscription`, `comments` |
| `Country`, `State`, `City` | stone location | `location` (Country) |
| `Diamond Image`, `Diamond Video` | media links | `imageUrl`, `videoUrl` |
| `Key To Symbols` | inclusions | `keyToSymbols` |

Also sent: `Girdle %`, `GirdleThin`, `GirdleThick`, `Girdle Condition`, `Culet Size`, `Culet Condition`, `Fancy Color*`, `Is Matched Pair Separable`, `Allow Raplink Feed`, `Milky`, `Shade`, `Star Length`, `TRADE SHOW`.

## Notes

* **There is no total-price field.** Total = `RapNetPrice` x `Weight`. A markup set on the Pricing page is added to the price per carat.
* Several numeric proportions are `0.00` when the vendor has no measurement; treat `0` as "unknown".
* `Allow Raplink Feed` (`Y`) says whether the vendor permits the stone to be passed on to RapNet-style feeds.
* The vendor's own sample API key in its document is a placeholder; it was removed from the stored copy.
* Plain `http`: ask the vendor for an https address; the key and token are readable on the network until then.
* Not verified against the live service from this sandbox (the host is not reachable here).
