# M Suresh - live XML inventory feed

| | |
|---|---|
| Protocol | plain file download over https (REST adapter, GET) |
| Feed URL | `https://msureshco.com/msuresh_rapnet_feed.xml` |
| Format | XML, "RapNet Standard" layout |
| Login / key | none mentioned (the address itself is the only access control) |
| Rate limit | none mentioned; the hub caches the feed for 30 minutes |
| Vendor document | none - only the e-mail text below |

## What the vendor says the feed contains

Stone specifications (shape, color, clarity, cut, polish, symmetry), GIA / IGI report numbers and certificate links, high-resolution images, 360-degree videos and pricing details.

## How the hub reads it

The hub downloads the XML, finds the repeating stone element automatically and flattens each stone into one row. RapNet column names are recognised, for example:

| RapNet name | Meaning | Hub name |
|---|---|---|
| Stock # | stock number | `stockId` |
| Shape / Weight / Color / Clarity | the 4Cs | `shape` / `carat` / `color` / `clarity` |
| Cut Grade / Polish / Symmetry | finish | `cut` / `polish` / `symmetry` |
| Fluorescence Intensity | fluorescence | `fluorescence` |
| Lab / Certificate # | report | `lab` / `certificateNo` |
| Rapprice | Rapaport list price per carat | `rapPrice` |
| RapNetPrice | **net price per carat** | `pricePerCarat` |
| Rapnet Discount % | discount to list | `discount` |
| Diamond Image / Diamond Video / Certificate link | media | `imageUrl` / `videoUrl` / `certificateUrl` |

The tag names in this particular feed were not supplied, so run **auto-setup** and check the **Field mapping** tab before setting a markup.

## Open questions for the vendor

1. How often is the feed refreshed?
2. Is there a total-price field, or only price per carat?
3. Is the feed address private to you, or can it be shared?
