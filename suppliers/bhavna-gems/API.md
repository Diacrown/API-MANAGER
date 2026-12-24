# Bhavna Gems (bhv.unicron.in) - stock API

| | |
|---|---|
| Protocol | REST over HTTP (plain `http://`) |
| Request | `GET http://bhv.unicron.in/api/v1/getstone/<access key>` |
| Credential | the access key at the end of the address - set as `BHAVNA_GEMS_KEY` on the vendor's **Credentials** tab; never stored in these files |
| Vendor document | none supplied (only the address) |
| Rate limit | unknown - if the vendor states one, set "Minimum seconds between requests" on the Connection tab |

## What is known

* One GET request, with the key inside the address. The hub fills the key in for you (`{key}` in the Endpoint URL) and URL-encodes it.
* The reply format and field names are not documented. Run **auto-setup**: it detects JSON, XML or CSV, finds the list of stones, suggests the field mapping and marks the vendor live.
* After auto-setup, check the **Field mapping** tab, especially which column is the price (net price vs list price), before turning on a markup on the Pricing page.

## Open questions for the vendor

1. Is there an https address? (The key is sent in clear text over http.)
2. Is the whole stock returned in one reply, or is it paged?
3. Is there a limit on how often the address may be called?
4. Which price column is your net price?
