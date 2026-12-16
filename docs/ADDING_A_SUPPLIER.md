# Adding a new supplier

**Normal way — in the console:** *Add vendor* → *Credentials* → *Run auto-setup* → review *Field mapping* → copy the live link. Then paste the vendor's original document into `suppliers/<id>/source/` and fill in the vendor's **Docs** tab.

**By hand (optional):** copy `suppliers/_template` to `suppliers/<id>` (folder name = id), edit `supplier.json`, put secrets only in `.env`, and add the variable names to `.env.example`.

`params` entries are either `{ "name": "...", "env": "ENV_VAR" }` (secret; optional `"envAlt": ["ENV_VAR_2"]` for alternate values auto-setup should also try) or `{ "name": "...", "value": "..." }` (fixed, non-secret).

Two protocols are supported: `soap-1.1` (template: `supplier.json`) and `rest` (template: `supplier.rest.json`; JSON/XML/CSV over HTTP with bearer/basic/header/query auth and page/offset/next-link pagination). For anything else (FTP, OAuth2…) add a branch in `acquire()` in `src/hub.js` that returns `{ format, rows, raw, pages }` — mapping, caching, the console and the public API then work unchanged.
