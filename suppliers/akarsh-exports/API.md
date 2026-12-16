# Akarsh Exports – Stock API

| | |
|---|---|
| Supplier id | `akarsh-exports` |
| Protocol | SOAP 1.1 web service (.NET ASMX) |
| Endpoint | `http://akarshexports.com/GetStock.asmx` |
| WSDL | `http://akarshexports.com/GetStock.asmx?WSDL` (standard for ASMX; **not yet fetched**) |
| Transport | **plain `http` – credentials travel unencrypted** (ask Akarsh for `https`) |
| Auth | username + password passed as the two **parameters** of the method (no header/token) |
| Credentials live in | `.env` → `AKARSH_USERNAME`, `AKARSH_USERNAME_ALT` (second candidate), `AKARSH_PASSWORD` |
| Status | **unverified** – documented by the supplier, not yet called successfully from Diacrown |
| Original supplier document | `source/Akarsh_Website_API_Stock_Service.docx` |

## Operations (service `GetStock`, port `GetStockSoap`)

| Operation | Parameters | Returns | Purpose |
|---|---|---|---|
| `GetWebStock` | 1st = user name, 2nd = password (both `string`) | `string` | The stock list |
| `HelloWorld` | none | `string` | ASMX sample method – harmless connectivity test, needs no login |

The supplier's document only shows `GetWebStock("<user>", "<password>")` in C#, so the **real parameter element names are not documented**.

## Request (SOAP 1.1)

```http
POST /GetStock.asmx HTTP/1.1
Host: akarshexports.com
Content-Type: text/xml; charset=utf-8
SOAPAction: "http://tempuri.org/GetWebStock"
```
```xml
<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <GetWebStock xmlns="http://tempuri.org/">
      <username>…</username>
      <password>…</password>
    </GetWebStock>
  </soap:Body>
</soap:Envelope>
```
⚠ `http://tempuri.org/` and `username`/`password` are ASMX **defaults/assumptions**. ASMX silently treats a wrongly named parameter as empty, so a wrong name looks like "invalid login". In the Stock Hub console, **Overview → Run auto-setup** reads the live WSDL and corrects these automatically (CLI: `node src/cli.js inspect akarsh-exports`).

## Response
`GetWebStockResult` is a single **string**. The supplier does not say what is inside (XML, JSON or CSV all occur with ASMX stock feeds). The gateway auto-detects JSON / XML / CSV and returns one record per stock item. Auto-setup detects the format, suggests a `fieldMap`, and marks the vendor live. Afterwards:

1. Review **Field mapping** in the console (`{"SupplierField": "diacrownField"}`); set `response.recordPath` on the Connection tab only if records are nested somewhere unusual.
2. Document the fields in the table below (the **Console** tab shows the raw response and field list).

| Supplier field | Meaning | Type | Example | Diacrown field |
|---|---|---|---|---|
| _to be filled from the first real response_ | | | | |

## Limits & errors
* The supplier's own sample client sets `maxReceivedMessageSize="2147483647"` — the **response can be very large**. The gateway therefore caches (15 min TTL), shares one in-flight call between concurrent requests, and serves the last good snapshot if Akarsh is down. Never call it per page-view.
* Errors arrive as a SOAP Fault (surfaced as `SOAP fault: …`) or as short plain text such as a login message (surfaced as `Supplier returned text that is not JSON, XML or CSV: "…"`).
* No rate limit is documented – keep the 15-minute TTL unless Akarsh agrees to more.

## Using it from .NET (the supplier's own instructions, condensed)
1. Visual Studio → right-click **Service References** → **Add Service Reference…**
2. Address: `http://akarshexports.com/GetStock.asmx` → **Go** → **OK** (namespace e.g. `ServiceReference1`).
3. Call it:
   ```csharp
   var client = new ServiceReference1.GetStockSoapClient();
   string data = client.GetWebStock("<user name>", "<password>");
   ```
4. In `App.config` / `Web.config`, add `maxReceivedMessageSize="2147483647"` to the `<binding>` under `<basicHttpBinding>`, otherwise large stock lists fail.

## Open questions for Akarsh
- [ ] Is `https` available?  - [ ] Exact response format and a field dictionary  - [ ] Which of the two supplied usernames is the API login? (auto-setup tries both)  - [ ] Allowed call frequency  - [ ] Can our server IP be whitelisted?

## Change log
- 2026-12-16 – Entry created from supplier document; adapter + mock tests written; not yet verified against the live service.
- 2026-12-16 – Added `HelloWorld` connectivity test and alternate-username support for auto-setup.
