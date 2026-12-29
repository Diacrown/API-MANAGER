# Jodhani Brothers

Status: **unverified** (never called from the build environment).

| | |
|---|---|
| Type | .NET ASMX web service, used through SOAP 1.1 |
| Address given by Jodhani | `https://jodhani.in/web_services/jodhani.asmx/Stock_API` (the plain-web form of the operation) |
| Address the hub calls | `https://jodhani.in/web_services/jodhani.asmx` (operation `Stock_API`) |
| Service description | `https://jodhani.in/web_services/jodhani.asmx?WSDL` (read by auto-setup) |
| Inputs | `user_name`, `password` (two parameters; no token or header) |
| Credential names in the hub | `JODHANI_USERNAME`, `JODHANI_PASSWORD` (Credentials tab; never stored in these files) |
| Transport | https |

## Assumed
- The service accepts SOAP 1.1 like other ASMX services, with namespace `http://tempuri.org/`. Auto-setup corrects the
  namespace and SOAPAction from the WSDL, and lists the real operation names if `Stock_API` is not found.
- The reply layout (JSON text, XML text or a data set) is detected automatically; it is not documented.

## Open questions for Jodhani
- Is the price the net price per carat or the list price? What do the discount columns mean?
- Does Jodhani allow calls only from approved addresses?
- How often does the stock change (sets the cache time)?
