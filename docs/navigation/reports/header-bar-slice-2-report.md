# Header bar slice 2: search and customer preview — implementation report

Date: December 24, 2026. Governing requirements: `attached_assets/Pasted--Header-bar-slice-2-search-and-customer-preview-Use-the_1798070232170.txt` (approved by Randy, Dec 23, 2026). Crews (slice 3) and weather (slice 4) are not started.

## What was built

| Area | Result |
|---|---|
| Access | One rule (`lib/db/src/globalSearch.ts`, applied on the server by `lib/globalSearchAccess.ts`) for search, recent items and preview. The header uses the same rule only to offer filters. |
| Server | `routes/globalSearch.ts`: `GET /api/search`, `/api/search/recent`, `/api/search/customers/:id`. Read-only, company-scoped, `private, no-store`. |
| Reused rules | Contracts use `loadContractList` and its displayed status; estimate and invoice search conditions are now shared with `listEstimates` / `listInvoices`; invoices use `currentInvoiceRow()` and also exclude cancelled. |
| Header | Search box between breadcrumbs and bell; icon button when the header is under 48rem (CSS container query). ⌘K / Ctrl+K. |
| Window | Filters, grouped results, recent items, pages and tools, customer preview, phone layout, unsaved-changes guard. |
| Log a call | `?log=1` on the customer page opens the existing dialog once and is removed with `replace`. |
| Recent | `recentItems:<company>` holds `{type,id}` only, five of each; the old customer list is read until the first write. |
| Tools | Button removed; `/dashboard/tools` and every tool address unchanged. The dashboard's ⌘K button opens search. |

No database change, migration or publish.

## Fixed in review
- Open map did nothing for a second customer while the Maps page was already open. The page now acts on each new `?customerId=`, ignores a late answer for an earlier one, and clears the link on Close. Covered in `PropertyMapsPage.rendered.test.tsx`.

## Known limitation
- Choosing **New ticket** for a customer while already on the New ticket page does not change that open form's customer (the header's New menu behaves the same way). The form was left alone so typed details are not discarded.

## Choices where the requirements left room
- Search items for contracts carry an extra `line` field so the service line can be translated.
- Contract results are ordered like the Contract Center table's default (end date, then customer). The one-line "representative season" rule moved to `lib/db/src/contractRowTerm.ts` so both use it.
- A billing phone match is labelled with the billing contact, billing name or company, else the customer name.
- The preview lists every current contract season, since a customer can have more than one agreement.
- "Phone layout" is under 768px, the app's existing mobile breakpoint.
- Contract search loads the company's whole contract list per request (as the Contract Center does). It was not timed against production-sized data.

## Verification
- Server: access rules (one case per role) and a real-PostgreSQL test in two throwaway companies (one case per role across search, recent and preview; phone formats; current invoices; voided/inactive exclusion; literal `%` `_` `\`; cross-company; Invoice Center off).
- Client: `components/search/HeaderSearch.rendered.test.tsx`, `pages/CustomerDetail.logCall.rendered.test.tsx`, recent-store tests, updated route regression test.
- Full CRM suite: apart from one assertion that was updated for this change, the failures (19 files, 52 tests) are the same on an unchanged copy of the previous commit.
- Typecheck: no errors in new code; existing CRM and API errors remain.
- Layout measured with no horizontal overflow: box at 1440 (sidebar open and closed) and 900 (closed); icon at 900 (open) and 390.

### Screenshots (`assets/header-bar-slice-2/`)
Taken from the running CRM dev server with every `/api/*` request answered by synthetic fixtures; no data was read or written. They show layout, not server behaviour (the server tests cover that). A signed-in session against the real API was not exercised.

`results-customer-preview`, `phone-number-match`, `before-typing`, `results-dark-900`, `phone-results`, `phone-preview`, `field-manager-results`, `spanish-results`, `spanish-phone-dark` (all `.png`).
