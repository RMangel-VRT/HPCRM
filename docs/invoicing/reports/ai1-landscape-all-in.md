# AI1: Landscape all-in category

## What changed

- New revenue type `all_in` and posting key `landscape_all_in` (appended last, off by
  default). Allowed on estimates and PR invoices; not a labor or ticket-work key.
- Migration `0140_landscape_all_in_posting_key.sql` widens the five posting-key CHECKs.
  Applied to Development only. Nothing was published or written to QuickBooks.
- QuickBooks setup gains the All-in column; the custom line form gains the "All-in price"
  chip. Revenue screens show the type in grid order.

## Verification

- New server tests (`landscapeAllIn.integration.test.ts`) and chip tests pass, including
  estimate to PR invoice, readiness, the posted item, Revenue by trade and tie-out.
- QuickBooks setup was viewed with fixture API responses: wide and narrow windows scroll
  inside the table. It was not exercised against live data.

## Failures also present on the untouched base

- API typecheck (584 errors) and CRM typecheck (208 errors): same counts and files before
  and after. Scripts, mobile and mockup typechecks pass.
- `EstimateSettings.rendered.test.tsx`: 9 failures.
- `estimateSetup.integration.test.ts`: 1 failure (the revenue grid now returns
  `qboItemName`, which the test says it should not).

## Note for later posting keys

A test that replays an older posting-key migration narrows the CHECKs again in the shared
Development database. `estimateSetup.integration.test.ts` now replays 0140; move it to the
newest posting-key migration when another key is added.
