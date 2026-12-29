# Shree Ramdoot Gems (SRD)

Status: **unverified** (never called with a real token from the build environment).

| | |
|---|---|
| Type | SOAP 1.1 web service (ASMX) |
| Address | `http://api.srd.world/webservice.asmx` (plain http) |
| Service description | `http://api.srd.world/webservice.asmx?WSDL` |
| Login | one parameter, `Token`, issued by SRD in its "STOCK API ACCESS" e-mail |
| Help document | https://srd.world/images/APIHelpDesk.pdf (not yet read: please add it to `source/`) |
| Credential name in the hub | `SHREE_RAMDOOT_TOKEN` (Credentials tab; never stored in these files) |

## What is used
SRD's service offers only `GetSearchDiamond_JSON`, `_XML` and `_Dataset` (read from its WSDL by auto-setup); it has no
"WithoutPrameters" method. The hub calls **`GetSearchDiamond_JSON`** with the `Token` and the 20 filters
(`Shape, Color, Clarity, Cut, Polish, Symm, Flour, Lab, FromSize ... ToDepthPer`) all **blank**. Shree Krishna's
documentation (same software) says blank filters return the whole stock; this is assumed for SRD and **not verified**.
The reply is assumed to be JSON of the form `MESSAGE` (status line) + `TABLE` (the stones).
**Run auto-setup** to confirm: it corrects the namespace and SOAPAction from SRD's own WSDL.

## Open questions for SRD
- Is the price the net price per carat or the list price? What do the discount columns mean?
- Is there an https address? Does SRD allow calls only from approved addresses?
- How often does the stock change (sets the cache time)?
