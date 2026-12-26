# RC5: QuickBooks tie-out

Invoicing > Reports > Tie-out compares one month of issued CRM invoices with the
stored QuickBooks income, by account ID. Not published.

## How it works
- `qbo_item_cache.income_account_id` (migration `0134`) fills on the next
  "Pull items". There is no backfill: **pull items once before the first run.**
- CRM amounts are RC4's Revenue by trade lines, placed through each invoice's
  frozen `qbo_item_map` (with the plants fallback).
- QuickBooks amounts come from `revenue_qbo_income_months`. Refresh is the
  existing admin-only year refresh.
- API: `GET /api/invoices/reports/tie-out?month=YYYY-MM` (admin, office, billing tag).

## Choices to know about
- Total discount account: read (GET only) from the month's discounted invoices
  in QuickBooks (`DiscountAccountRef`), because responses are not stored. It is
  compared only when they all name one account that the income report knows.
  If that account also receives item sales, the discount is netted into its row.
  This read has not been tried against the live QuickBooks company.
- A second "unknown" group covers invoices with no recorded item (not frozen).
- "Not reconciled" includes invoices voided in QuickBooks.

## Verification (December 26, 2026)
- New: `tieOutReport.integration.test.ts` (5) and `TieOut.rendered.test.tsx` (2) pass.
- QuickBooks item and invoice suites: 96 of 97 pass. The failure
  (`estimateSetup.integration.test.ts`, grid must not expose `qboItemName`) also
  fails on the starting code.
- Revenue: disposable-database suite 7 of 7; rendered Revenue suites pass.
  `EstimateSettings.rendered.test.tsx` has 9 failures, same on the starting code.
- Root `pnpm run typecheck` does **not** pass, before or after this change: API
  (435 error lines) and CRM (207) match the starting code.
- Page checked in a production build with intercepted example data.
