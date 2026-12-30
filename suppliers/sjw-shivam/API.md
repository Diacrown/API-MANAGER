# SJW Shivam Jems (sjworldapi.azurewebsites.net) - stock API

| | |
|---|---|
| Protocol | SOAP 1.1 over HTTPS (an ASMX web service) |
| Service | `https://sjworldapi.azurewebsites.net/share/sjapi.asmx` |
| Operation | `GetData` (help page: `...sjapi.asmx?op=GetData`) |
| Credentials | `SJW_USERNAME` and `SJW_PASSWORD` - set on the vendor's **Credentials** tab; never stored in these files |
| Vendor document | none supplied (only the address of the GetData page) |
| Rate limit | unknown - if the vendor states one, set "Minimum seconds between requests" on the Connection tab |

## What is known

* One operation, `GetData`, taking a user name and a password. The input names used here (`UserName`, `Password`) are the usual ones and are **not confirmed**: the vendor's GetData page was not available when this was written.
* Run **auto-setup**. It reads the service description (`?WSDL`) and takes the real input names from it. Each value stays with its own field: it matches by name, then by meaning (user name / password), and only then by position, and it sends the inputs in the order the service lists them. If the service lists a different number of inputs, the **Read WSDL** step names them.
* The reply format is not documented. Auto-setup detects JSON, XML or CSV, finds the list of stones and suggests the field mapping, and marks the vendor live **only when it recognises a stone id and a carat column**.
* After auto-setup, check the **Field mapping** tab, especially which column is the price (net or list), before turning on a markup on the Pricing page.

## Open questions for the vendor

1. Is the whole stock returned in one reply, or is it paged?
2. Is there a limit on how often the service may be called?
3. Which price column is your net price?
