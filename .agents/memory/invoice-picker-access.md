---
name: Invoice picker access
description: Why invoice line search reads catalogs through invoice-authorized endpoints, and which Custom categories invoices allow.
---
Invoice line search must read catalogs (plants, hardscape, irrigation, labor rates, quick items, service categories) through invoice-authorized read endpoints, never the estimate/catalog endpoints. Saving a Custom line to a catalog stays admin/office only.

**Why:** billing-tagged field users can edit invoices but are not estimate users; the estimate and catalog endpoints returned 403 for them (IC12 review finding). Relaxing estimate/catalog permissions was rejected.

**How to apply:** shared estimate picker components take their data source from a context; estimates keep the default and invoices supply the invoice source. MA/SN Custom lines may also use their own contract categories (grounds/chemical/snow); these have no estimate umbrella, so they are never saved to a catalog, and the stored line keeps the invoice category.
