# Narola Diamonds Pvt. Ltd. (apichn.narola.in) - stock API

| | |
|---|---|
| Protocol | REST over HTTPS |
| Request | `GET https://apichn.narola.in/admin/StockShare/StockShareAPIResult?username=<user>&Access_Key=<key>` |
| Credentials | `NAROLA_ACCESS_KEY` (the `Access_Key` value, the only secret) - set on the vendor's **Credentials** tab; never stored in these files. The `username` is the account name in the address and is built in |
| Vendor document | none supplied (only the address) |
| Rate limit | unknown - if the vendor states one, set "Minimum seconds between requests" on the Connection tab |

## What is known

* One GET request with the username (built in) and the access token as query parameters. The hub adds the token for you and URL-encodes it.
* The reply format and field names are not documented. Run **auto-setup**: it detects JSON, XML or CSV, finds the list of stones, suggests the field mapping and marks the vendor live **only when it recognises a stone id and a carat column**.
* After auto-setup, check the **Field mapping** tab, especially which column is the price (net price vs list price), before turning on a markup on the Pricing page.

## Open questions for the vendor

1. Is the whole stock returned in one reply, or is it paged?
2. Is there a limit on how often the address may be called?
3. Which price column is your net price?
4. Can the access key be sent in a request header instead of the address?
