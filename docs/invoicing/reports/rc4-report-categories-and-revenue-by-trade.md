# RC4: report categories and revenue by trade

## What was built
- `report_category` on `estimate_lines` and `invoice_lines` (migration `0133_report_categories.sql`, nullable, no backfill).
- Every line writer sets it; copies (revisions, duplicates, progress bills, change orders, accepted-estimate feed)
  keep the source value, including NULL. NULL displays the posting key's label (`reportCategoryLabel`).
- Project ledger lines carry `category` and `reportCategory`; `RevenueBreakdownCard` renders under project billing.
- `GET /api/invoices/reports/revenue-by-trade?month=YYYY-MM`, page `/dashboard/invoicing/reports/revenue-by-trade`.
  It reuses `splitLaborDiscount` from the QuickBooks body builder.

## Decisions and limits
- Custom lines: the client sends the chosen chip's English label. A custom line saved to a catalog takes that
  catalog item's category instead, like any other catalog line.
- Free-entry service/equipment/fee lines, not listed in the plan's table, use the key's label.
- The value is never recomputed. Changing the category of an existing manual draft line keeps the old report category.
- The header badge is also withheld, with a separate count, when QuickBooks holds different figures
  (mismatch, edited there, or voided there).
- The supplied mockup for the breakdown screen was not in the repository; the card follows the written description.

## Screenshots
Taken from the running dev server with intercepted `/api` fixtures (no data read or written).

![Revenue by trade](assets/rc4-revenue-by-trade.png)
![Revenue breakdown](assets/rc4-revenue-breakdown.png)

## After merging MB1 (847a49b)
The merge had no conflicts. `materializeMonthlyDraft` keeps MB1's draft selection and "(added charges)"
title, and its one line insert, shared by all cases, sets `reportCategory`. `InvoicingRail` keeps MB1's
unbilled count badge and adds the Reports group. MB1 has no migration.

Tests below are in `artifacts/api-server/src/services/rc4ReportCategories.integration.test.ts`.

| Confirmation | Proof |
| --- | --- |
| Monthly lines save the category on a new draft, a charge added to an open draft, and a late charge on its own "(added charges)" invoice | "saves it on monthly contract lines: new draft, open draft, and the added-charges invoice" |
| Both columns allow blanks; code that does not set them still saves | "still saves estimate and invoice lines from code that does not set it"; `information_schema` reports both nullable |
| Older lines without a category work | "covers recorded work, quoted jobs and accepted-estimate feeds, and the ledger falls back to key labels" (ledger); "counts a revised invoice once, at its current revision, and labels legacy lines" (report) |
| The migration only adds | `0133_report_categories.sql` is two `ADD COLUMN IF NOT EXISTS` statements; a second run is a no-op |

## Existing lines on the live app
No filling in is needed. Publishing adds the two columns and copies no data, so every existing line is blank,
and a blank line shows the posting key's label wherever it is read. Money, QuickBooks amounts and trade/type
placement come from the posting key, not from this column.

Filling old lines is not recommended: the catalog item may have changed since the line was written, so the
value would be a guess. If the owner wants it anyway, it should be a separate, reviewed, data-only script
that updates only rows where `report_category IS NULL`, only from a source that still identifies the original
item, run first as a read-only count, then in one transaction after a backup, with owner approval.

## Safety
Nothing was published. No real invoice was created, pushed or sent: tests use disposable companies in the
development database with mocked or stand-in QuickBooks and email, and screenshots used intercepted fixtures.

## Checks against latest main (847a49b)
Compared with a clean copy of main using the same installed packages and development database.

- **Typecheck:** libraries, mobile, mockup and scripts pass on both. API (592 lines) and CRM (207) errors are
  the same by file and error code on both; all pre-date this work.
- **Schema check:** passes (extensions, drift, required SQL objects, declaration parity).
- **MB1:** `invoiceMonthlyUnbilled.integration.test.ts` and the `MonthlyContractBilling*` screen tests
  (including `.unbilled.rendered`) pass; with the RC4 tests, 21 API and 55 screen tests.
- **Full API suite:** branch 210 failed / 5053 passed; main 216 failed / 4978 passed.
- **Full CRM suite:** branch 57 failed / 2544 passed; main 52 failed / 2475 passed.
- **Main is not clean.** 86 API and 34 CRM failing test names in invoice, contract, estimate or billing files
  fail on both (for example `invoiceMonthly.integration` "provisions ten permanent bindings").
  They were compared by name, not fixed or diagnosed.

Failures seen only on the branch in the full runs:

| Failure | Outcome |
| --- | --- |
| Five screen tests expecting the old custom-line request | Caused by RC4; expectations updated, 112 of 112 in those files pass |
| `campaignRoundLists` database deadlock during cleanup | Passed when rerun |
| `estimateCatalogSaves` ordering between tied names | Passed when rerun |
| `qboCustomerPush` "Customer sync busy" during cleanup | Intermittent: also happened on main |

The full suites ran before the last two edits (an optional `reportCategory` on the invoice line type, and the
five screen-test expectations). Typecheck and the three screen-test files were rerun after them. One of those
112 tests failed once after the edit and passed on the next run with no change.
