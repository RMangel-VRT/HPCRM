# IC7 monthly contract billing

## Status and safety

Implementation and local verification finished on November 26, 2026. **The owner
explicitly waived the real QuickBooks sandbox push/send check**, saying “skip
this we will check in production.” Development has no QuickBooks connection.
This is not a claim of successful sandbox delivery or production verification.
Production checking remains the owner's separate responsibility; this waiver
does not authorize this task to publish, write production data or send real
email. The supplied slice says “Randy's address” but does not give an exact
recipient; no recipient was guessed.

Nothing was published by this work. No production database or production
QuickBooks writes were performed. No real customer or owner test email was sent.
No existing QuickBooks item linkage was changed. Disposable fixture companies,
users, invoices and credentials were removed after verification.

## Important remaining risk: destructive audit imports

The final completion check identified an **unfixed duplicate-billing path**:
`/api/admin/contract-center/import` can replace or remove an audit-imported
agreement without checking live invoice claims. Its agreement deletion cascades
to payment rows, while the existing invoice retains old source IDs. Reimported
payments therefore look new to a later monthly run and can be appended again.

The ordinary payment-save and pattern-date protections described below do **not**
cover that destructive import path. Do not replace or remove an audit-imported
agreement that has live monthly invoices until this is guarded. The required
correction is fresh claim validation under the shared company transaction lock,
plus actual import-endpoint replacement/removal regressions for draft and issued
claims, with cancelled/void claims permitting corrections. That correction was
not implemented in this task.

## Ownership and predecessor integration

- Inspected the merged IC2 draft editor, IC3 push/read-back/PDF flow, IC5 Gmail
  claims/send previews and IC6 payment/reconciliation interfaces. Reused those
  actual interfaces rather than adding push/send implementations.
- Monthly reads call `loadContractRevenueRows` for the same first-of-month date
  as both range bounds. Its additional fields are additive. Its default query
  still excludes unsigned sent terms; only the monthly exception projection
  opts into them. The legacy `ContractRevenueRow` type remains compatible.
- Category choices are company-owned setup facts. Payment amounts remain owned
  by Contract Center; review corrections use its existing term endpoint.
  No branch allocation or independent contract-list reader was introduced.
- The narrow review correction permits billing-tag users to clear exactly
  `needsReview: false` through the existing owner endpoint, behind Invoice Center.
  Mixed changes and other existing Contract Center permissions remain unchanged.
  Customer linkage still opens the existing owner-restricted QuickBooks flow.
- Creation uses the Contract Center company gate, a customer/month advisory
  lock, a fresh source read under that gate and one transaction per customer.
  The live line-source index is the final uniqueness barrier. A remediated source
  can append to the existing monthly draft without overwriting prior edits;
  an issued group is not silently replaced.
- Contract Center schedule replacement now preserves payment IDs for the same
  term/component/calendar month, including pattern date expansion and exact-date
  saves. A future-only edit cannot turn a billed current-month payment into a new
  source. Changes to the amount/fee classification or removal/rename/date shift
  of a live claimed payment return an explicit conflict. Cancel the draft or void
  the invoice through the existing workflow before correcting that obligation;
  existing invoice snapshots never change with the schedule.
- `mutateDraft` remains the only draft-money writer. Monthly source lines are
  editable with their source identity preserved. Snapshot events retain the
  season/form context used by later invoice display and email wording.
- Monthly screen requests capture company, include user/company in query keys,
  refresh the run on return, and process push/send sequentially with row outcomes.
  Send confirmation uses predecessor send previews and actual selected recipients.
- Runs contains Monthly contract billing only. New setup bindings are hidden
  and their write paths reject access when Invoice Center is disabled.

## Migration proof

New migration: `.migration-backup/migrations/0101_invoice_monthly_billing.sql`.
Historical migration files were not edited or renamed.

- Drops historical binding check names and adds the widened ten-key
  `qbo_umbrella_items_key_v2_check`.
- Keeps six estimate umbrella keys unchanged; adds four separate contract keys
  and default bindings. Existing links are preserved.
- Adds company-scoped unique component-category choices with constrained values.
- Development migration command applied one migration, baselined zero and found
  115 up to date.
- Real-PostgreSQL tests replay the migration three times against a disposable
  predecessor-built schema, insert newly allowed keys, verify the new check name,
  and verify company provisioning and unchanged estimate umbrellas.
- `check-schema-drift`, required SQL-object checks and disposable declaration
  parity all passed. `typecheck:libs` passed.

Evidence: `generated-artifacts/ic7/migrate.log`, `schema.log`, `libs.log`.

## Automated checks and baseline

All evidence paths below are under ignored `generated-artifacts/ic7/`.

| Check | Result |
|---|---|
| Original API baseline (invoice maths, editor, route guards) | 168 passed |
| Expanded selected API suites | 243 passed across 8 files |
| Existing Gmail suite + three-contract delivery suite, sequential | 10 passed; delivery suite overlaps selected API by 1 |
| Payment-identity regression + monthly workflow + existing Contract Center lifecycle suite | 128 passed across 3 files; overlaps selected API by the monthly workflow suite |
| Selected invoice/monthly/setup rendered suites | 68 passed across 3 files |
| Existing invoice rendered baseline | 53 passed; same suite now 54 passed |
| Broader existing Estimate Settings suite | Same 3 failures and 15 passes on isolated original source and current source |
| API TypeScript diagnostics | 585 before and after; no new file/code diagnostic categories |
| Client TypeScript diagnostics | 183 before and after; identical normalized diagnostics |
| Whitespace validation | `git diff --check` passed |

The full workspace typecheck is **not clean**. Existing failures were not
suppressed. Reliable retrospective baselines used isolated original-source
archives, sibling frontend sources, rebuilt library declarations and installed
dependencies without changing the working tree. Incomplete archives and the
initial mixed-source diagnostic capture were discarded as comparison evidence.

Tests cover exact mappings, saved choices and company isolation; snow fees and
prefixes; parent branch grouping without snow invention; integer totals, PO/memo
rules and snapshots; every exclusion and remediation; source editing; live source
uniqueness, concurrent reruns, cancellation/recreation; review-only owner writes;
feature/role/company guards; reminder Colorado boundaries; migration replay;
unchanged six estimate keys; screen steps, tiles, expansion, actions, retries,
push/send sequencing and reminders.

The three-contract delivery test uses a real disposable database with **mocked
QuickBooks, PDF storage/rendering and Gmail I/O**. It creates two MA and one SN
invoice, exercises a definitive push failure and retry, pushes sequentially,
checks mirrored first-of-month dates and terms, verifies period/contract/payment
wording remains frozen after live term edits, sends all three through mocked
transport, and proves rerunning creates no duplicate. This is not live sandbox
evidence. Synthetic mailbox fixtures are sync-disabled and credential-free.

Logs: `baseline-api.log`, `final-api-selected.log`, `email-sequential.log`,
`baseline-client.log`, `final-client-selected.log`, `baseline-extra-client.log`,
`final-client.log`, `clean-api-baseline-types.log`, `final-api-types.log`,
`baseline-client-types.log`, `final-client-types.log`.

Completion-check correction: the original implementation only tested source
IDs remaining unchanged. The actual owner payment endpoint previously deleted
and reinserted those rows. `schedule-identity-tests.log` now proves actual endpoint
resaves, future edits, date expansion, pattern-to-explicit conversion and issued
invoice reruns preserve current-month line counts and totals. Billed changes and
removals are rejected atomically; a local void releases the claim for correction
without rewriting the old snapshot. No provider was called by this regression.
`schedule-api-types.log` retains the same 585 diagnostic baseline.

## Browser verification and screenshots

One signed-in journey used a disposable, isolated company with three sample
contracts and no QuickBooks connection:

1. Default December 2026 run displayed four steps, 2 initially ready invoices,
   a December 1 date, and 2 unknown parent-branch components.
2. Bulk Grounds maintenance cleared those exceptions. The parent became one MA
   invoice, snow remained SN, and no branch customer invoices were invented.
3. Create produced exactly 3 monthly drafts: MA-1001, MA-1002 and SN-1001.
   Database checks confirmed first-of-month transaction dates.
4. Push all correctly stopped at missing item/QuickBooks readiness, showed three
   red failed rows and Retry. Retrying remained safely blocked. No QBO IDs or
   external invoices were created.
5. A generated MA draft opened in the existing editor. Title and memo changes
   saved and persisted, and the draft remained accessible in Drafts.
6. The next-month reminder was absent once drafts existed.
7. Cleanup confirmed zero remaining rows for the fixture company, user,
   customers, invoices and settings. The synthetic credential file was deleted.

Screenshots (local verification, **not successful sandbox push/send**):

- `generated-artifacts/ic7/01-monthly-run-before-drafts.png`
- `generated-artifacts/ic7/02-monthly-run-after-create-drafts.png`
- `generated-artifacts/ic7/03-monthly-run-push-failed.png`
- `generated-artifacts/ic7/04-monthly-run-final-reminder-absent.png`
- `generated-artifacts/ic7/signed-out.jpg` confirms sign-in protection.

Spanish strings are supplied for all new paths and actions; the account-level
language switch was not exercised in this browser pass. No live or
browser-intercepted send was attempted.
After the screenshot pass, the contract column was switched to the existing
translated form/pattern labels instead of raw enum values; a focused rendered
regression verifies that correction.

## Changed files

Schema and contracts:
- `.migration-backup/migrations/0101_invoice_monthly_billing.sql`
- `lib/db/src/schema/estimateSetup.ts`
- `lib/db/src/invoiceContracts.ts`
- `lib/db/src/invoiceMonthlyContracts.ts`
- `docs/ownership/data-ownership-map.md`

API:
- `artifacts/api-server/src/lib/contractRevenue.ts`
- `artifacts/api-server/src/lib/contractCenterPersistence.ts`
- `artifacts/api-server/src/services/invoiceMonthly.ts`
- `artifacts/api-server/src/services/invoices.ts`
- `artifacts/api-server/src/services/invoiceReads.ts`
- `artifacts/api-server/src/services/invoiceEmail.ts`
- `artifacts/api-server/src/services/qboItems.ts`
- `artifacts/api-server/src/routes/invoices.ts`
- `artifacts/api-server/src/routes/qboItems.ts`
- `artifacts/api-server/src/routes/contractCenter.ts`
- `artifacts/api-server/src/routes/contractCenterLifecycle.ts`

Web:
- `artifacts/highplains-crm/src/App.tsx`
- `artifacts/highplains-crm/src/components/invoices/InvoicingRail.tsx`
- `artifacts/highplains-crm/src/lib/invoices.ts`
- `artifacts/highplains-crm/src/shared/estimateSetup.ts`
- `artifacts/highplains-crm/src/pages/MonthlyContractBilling.tsx`
- `artifacts/highplains-crm/src/pages/InvoicingHub.tsx`
- `artifacts/highplains-crm/src/pages/QuickBooksSetup.tsx`
- `artifacts/highplains-crm/src/i18n/locales/en.ts`
- `artifacts/highplains-crm/src/i18n/locales/es.ts`

Tests:
- `artifacts/api-server/src/services/invoiceMonthly.integration.test.ts`
- `artifacts/api-server/src/services/invoiceMonthly.delivery.integration.test.ts`
- `artifacts/api-server/src/services/invoiceMonthly.schedule.integration.test.ts`
- `artifacts/api-server/src/routes/contractCenterLifecycle.test.ts`
- `artifacts/api-server/src/routes/invoices.test.ts`
- `artifacts/api-server/src/routes/qboItems.test.ts`
- `artifacts/highplains-crm/src/pages/MonthlyContractBilling.rendered.test.tsx`
- `artifacts/highplains-crm/src/pages/QuickBooksSetup.contract.rendered.test.tsx`
- `artifacts/highplains-crm/src/pages/InvoiceCenter.rendered.test.tsx`

This report and testing/source-identity memory topics document the verification
limitations and reusable isolation lessons. IC8 is the already-planned
downstream slice; jobs, accepted estimates, statements, revisions and per-storm
snow remain outside IC7.
