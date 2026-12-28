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

## What is assumed
SRD's address style and Token login match Shree Krishna's service, so this vendor starts from the same method,
`GetSearchDiamondWithoutPrameters_JSON`, and the same reply shape (`MESSAGE` status line + `TABLE` list of stones).
**Run auto-setup**: it reads SRD's own WSDL, corrects the namespace and SOAPAction, and lists the real operation
names if this one does not exist.

## Open questions for SRD
- Is the price the net price per carat or the list price? What do the discount columns mean?
- Is there an https address? Does SRD allow calls only from approved addresses?
- How often does the stock change (sets the cache time)?
