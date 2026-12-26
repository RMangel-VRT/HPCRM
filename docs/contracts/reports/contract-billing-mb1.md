# MB1: Missed contract billing check

Written against `main` at `fc1ac85`. No migration, table, column or setting was
added. Nothing was published, and no real invoice was created, pushed or sent.

## What changed

- **Billing start month** is derived: the earliest monthly invoice that is
  issued or superseded. Earlier months preview empty, and creating them returns
  `409 BEFORE_BILLING_START`. With no issued monthly invoice, nothing is blocked
  or reported.
- **Draft renewals** appear in the monthly run as `renewal_draft` and are never
  billed. Only the monthly path of the revenue loader reads them.
- **Unbilled check:** `GET /api/invoices/runs/monthly/unbilled`. It uses the
  run's own classification, one month at a time, over one read of the range.
- **Late charges** go to an ordinary draft if one is open, otherwise to a new
  draft titled "… (added charges)". Issued invoices and revision drafts are not
  touched.
- **Screens:** monthly billing panel and `?month=` link, To invoice banner, side
  menu badge, dashboard count and first item, contract page badges. English and
  Spanish.

## Choices worth knowing

- `contractBillingStart` lives in `lib/contractBillingStart.ts` and is
  re-exported from `invoiceMonthly.ts`, so the contract detail can use it without
  a circular import.
- An in-effect season "bills the line" for a month only when it has a billable
  payment above $0 in that month. A $0 row does not hide a draft renewal.
- The unbilled cache is also invalidated when an invoice is issued, not only on
  cancel or void, because issuing can set the billing start.
- The dashboard adds the count to both totals only when Invoice Center is on.

## Limits

- A contract charge billed by hand (a manual invoice, or directly in
  QuickBooks after the start month) is still listed, because no monthly invoice
  line claims it.
- The contract page badge shows only when a month has no invoice at all. A late
  charge in an already invoiced month is listed on the Invoicing screens.

## Verification

- **Test groups 1–11:** `invoiceMonthlyUnbilled.integration.test.ts`, disposable
  companies on the Development database. Issuing is simulated by setting the
  status; QuickBooks is not called. Passed, together with the dashboard section
  tests. All passed.
- **Group 12:** `MonthlyContractBilling.unbilled.rendered.test.tsx`, 14 passed,
  English and Spanish.
- **Monthly billing rerun (final):** 78 of 80 passed across the monthly billing
  and dashboard section files. The two failures are baseline failures, below.
- **Run timeouts:** these database tests exceed Vitest's 5 s default here. Use
  `--testTimeout=90000 --hookTimeout=90000`.
- **Typecheck:** fresh run after the last edit. API 592 and CRM 207 error lines,
  the same sets as the untouched copy (normalized for paths, line numbers and
  the printed `ZodError` type). No errors added.
- **CRM suite:** 2549 passed, 52 failed in 19 files. The same 52 fail on the
  untouched copy.

### Wider invoice and contract runs, against the untouched copy

No failure is new. "Untouched copy" is `fc1ac85` without MB1.

| Run | MB1 | Untouched copy |
| --- | --- | --- |
| Invoice and contract files | 8 files passed, 3 failed, 5 skipped; 228 tests passed, 3 failed | the same |
| Contract merge, charges and integrity (flags on) | 52 passed | 52 passed |
| Contract corrections (flag on) | 17 tests, 3 failed | the same 3 fail |
| RV1 revenue, disposable local PostgreSQL | 1 failed: `term_billing_months.id does not exist` | the same |

The other failures present on both:

- `invoiceMonthly` "provisions ten permanent bindings…" (19 found, 10 expected).
- `invoiceMonthly.schedule` "keeps payment claims…" (line 75 expects an
  `already_billed` exception; there is none).
- `invoiceRevisions` "updates the same remote Id…" (expects `r1.pdf`, gets
  `r1.v2.pdf`).
- `invoices.integration` "reruns migration twice…" (duplicate key on
  `invoices_live_number_idx`).

The schedule and revision tests stop at their stale line, so each was also run
once from a temporary copy with that one expectation changed. Both then passed
to the end on MB1 code. The copies were removed; the tests are unchanged.

### Completion check that does not pass

The project's schema check reports two differences on the shared Development
database: `estimate_lines.report_category` and `invoice_lines.report_category`.
MB1 adds no column and nothing in this change names them; they are RC4 work that
is not merged yet. They hold data and were not touched. The earlier parts of the
schema check passed, and so did the code review.

The owner allowed a one-time exception for completing MB1 with only these two
differences outstanding. The check itself is unchanged.

## Confirmations

Unless noted, tests are in `invoiceMonthlyUnbilled.integration.test.ts`.

1. **Claims helper type error is fixed, no new type errors.** `billingClaims`
   returns early for an empty list. Proof: the fresh typecheck above.
2. **Late charge on an invoiced month.** One new draft with its own number; the
   issued invoice and open revision draft are unchanged; a second run creates
   nothing. Proof: "puts a late charge on a new draft and never changes the
   issued invoice or an open revision".
3. **Open ordinary draft.** The charge is added to it and the user's title and
   memo are kept. Proof: "still appends a late charge to an open ordinary draft,
   keeping the user's title and memo".
4. **Before the billing start.** The run is refused and no invoice is created.
   Proof: "previews nothing before the start and refuses to create, keeping
   existing invoices visible".
5. **Draft renewals** show but are never billed. Proof: "shows a draft renewal
   without billing it, only while nothing else covers that line that month".
   Other `loadContractRevenueRows` users get the same rows. Proof: "leaves every
   other caller of the revenue loader unchanged when draft renewals exist". A
   one-time comparison of the old and new loader over the Development companies,
   plus a disposable one with draft and sent renewals, also matched.
6. **No migration, no real invoice created, pushed or sent, nothing published.**
   The change contains no migration or table definition file. Tests used
   disposable companies and set invoice status directly or used a stand-in
   QuickBooks; nothing was published.

Screens, from the running Development app with intercepted sample `/api`
responses (no data read or written):

![Monthly billing panel](assets/mb1-monthly-unbilled.png)
![Before billing start](assets/mb1-monthly-before-start.png)
![To invoice](assets/mb1-to-invoice.png)

The dashboard and contract page changes were checked by tests only, not by
screenshot.

## After publishing (Randy)

- The billing start month reads December 2026.
- September, October and November 2026 can't be run.
- December shows nothing unbilled, or lists exactly what is.
- Any 2027 renewal still in draft shows as "Renewal is still a draft" in January.

## Merging with RC4

No RC4 work is included. `main` was fetched before completion and was still at
`fc1ac85`. MB1 merges first.

RC4 also edits the monthly draft line insert (`services/invoices.ts`) and the
Invoicing side menu (`InvoicingRail.tsx`). Keep both sets of changes.
