# Progress Billing PB1 — Verification Report

**Slice:** PB1 (Billing Engine and Project Ledger)  
**Date:** December 14, 2026  
**Published:** **No — nothing was published or written to production.**

---

## Summary of Changes

1. **Migration & Index Swap (`.migration-backup/migrations/0127_progress_billing.sql`)**
   - Added `billing_stage` (`deposit | progress | final`, nullable), `progress_estimate_id` (FK to `estimates` `ON DELETE SET NULL`), `progress_expected_cents` (`>= 0`), and `invoices_company_progress_estimate_idx` on `invoices`.
   - Added `progress_fraction` (`numeric(9,6)`, `> 0 AND <= 1`), `progress_done_to_date` (`numeric(9,6)`, `>= 0 AND <= 1`), `progress_labor_discount_cents` (`>= 0`), and `progress_total_discount_cents` (`>= 0`) on `invoice_lines`.
   - Swapped `invoice_lines_live_source_idx` for:
     - `invoice_lines_live_source_v2_idx` on `(company_id, source_type, source_id) WHERE live AND source_id IS NOT NULL AND source_type <> 'estimate_line'`
     - `invoice_lines_estimate_line_once_per_invoice_idx` on `(invoice_id, source_id) WHERE live AND source_type = 'estimate_line'`
   - Mirrored all columns, checks, FKs, and indexes in `lib/db/src/schema/invoices.ts` and DTO/contract definitions in `lib/db/src/invoiceContracts.ts` (re-exported by `artifacts/highplains-crm/src/shared/schema.ts`).

2. **Shared Per-Line Discount Allocation (`lib/db/src/estimateMath.ts`)**
   - Exported `versionDiscountShares(lines, discounts)` sharing the exact BigInt largest-remainder allocation core used by `computeVersionTotals`.

3. **Project Ledger Reader (`artifacts/api-server/src/services/projectBilling.ts`)**
   - Implemented read-only `projectLedger(tx, companyId, estimateId)` covering live draft and issued invoices across estimate revisions (following `revision_id_map.lines` forward), legacy one-shot invoices as a `final` column, removed lines, `overBilled` flags, manual `"Extra (not on estimate)"` lines, QuickBooks `payment_state` paid totals, and after-discount net totals.

4. **Billing Engine & HTTP Routes (`artifacts/api-server/src/services/projectBilling.ts`, `artifacts/api-server/src/routes/projectBilling.ts`)**
   - Added `GET /api/estimates/:id/billing`, `POST /api/estimates/:id/billing/deposit`, `POST /api/estimates/:id/billing/progress`, `POST /api/estimates/:id/billing/remaining`, and `GET /api/tickets/:id/project-billing`.
   - Gated with `invoiceAccess` (admin, office, and `billing`-tagged users) and `isInvoiceCenterEnabled`.
   - Enforced rules-file lock order (`lockVisitCompany` → `invoiceOperationLock` → `estimates FOR UPDATE` → `lockVisitTickets`), estimate/job eligibility, non-decreasing `doneToDate` (`409 DONE_TO_DATE_DECREASE`), 100% cap (`409 LINE_OVER_BILLED`), single-draft upsert preserving manual lines, authoritative `amount_cents`, proportional + final-remainder discount shares, `progress_expected_cents`, and `progress_bill_built` / `job_source_created` events.

5. **Existing Flow Integration**
   - `estimateTotalProblem` (`invoiceJobSources.ts`) & `invoiceReads.ts`: validate progress bills against `progress_expected_cents` while keeping acknowledge-with-note unchanged.
   - `createDraftFromJobInTx` (`invoiceFeeders.ts`): runs **remaining** when the job's estimate already has any live progress invoice.
   - `estimateInvoiceAccounting` (`invoiceChangeOrders.ts`): returns `changeOrder: null` (and `listInvoiceChangeOrders` skips) when any live invoice has `billing_stage` set.
   - `invoiceSourceSync` (`invoiceSourceSync.ts`): progress jobs complete on `deliver` only when every live invoice is issued & sent and left-to-bill is `0`; `void` reopens a progress job only if currently complete.
   - `invoices.ts`: `patchInvoiceLine` and `replaceInvoiceLine` refuse quantity/rate edits on progress lines (`409 PROGRESS_LINE_LOCKED`); `deleteInvoiceLine` allows removing progress lines on non-revision drafts; `duplicateInvoiceLine` clears progress metadata; `reviseInvoice` preserves `billing_stage`, `progress_estimate_id`, `progress_expected_cents`, and line progress columns.

---

## Verification Results

### Schema & Migration Proof
- `pnpm --filter @workspace/scripts run migrate`: Applied `0127_progress_billing.sql` cleanly.
- `pnpm --filter @workspace/scripts run check-schema-drift`:
  - `check-schema-drift`: Schema is in sync with Drizzle declarations.
  - `check-required-sql-objects`: Passed.
  - `check-declaration-parity`: Disposable declarations match the verified Development logical catalog.
- Migration-built DB proof in `projectBilling.integration.test.ts`:
  - Replayed `0127_progress_billing.sql` twice in an isolated schema (`pb1_proof`).
  - Confirmed `invoice_lines_live_source_idx` dropped, `invoice_lines_live_source_v2_idx` and `invoice_lines_estimate_line_once_per_invoice_idx` present.
  - Confirmed same `estimate_line` allowed across two invoices, duplicate live `estimate_line` on the same invoice rejected (`23505`), duplicate non-estimate source across two invoices rejected (`23505`), and CHECK constraints enforced (`23514`).

### PB1 Integration Tests (`projectBilling.integration.test.ts` — 6/6 passed)
- EST-1042 ($266,510 gross, $6,510 discount, $260,000 net):
  - Deposit 25% (~$65,000.00 net), Progress 1 ($40,845.00 gross, ~$39,847.29 net), Progress 2 (~$52,437.06 net), Remaining (`final`): all 4 bills' discounts summed to **exact $6,510.00** and net totals summed to **exact $260,000.00**.
- Labor discount fixture: 50% deposit + remaining reconciled to exact `frozen_labor_discount_cents`, `frozen_total_discount_cents`, and `frozen_total_cents`.
- Engine guards, single-draft upsert, manual line survival, one-shot remaining, locked line edits, revision metadata carry-over, ledger void/legacy/removed/`over_billed` cases, change-order skipping, job status transitions, HTTP role access, and concurrent POST locking all passed.

### Existing Regression Suites
- Core Invoice Center, Feeders, Revisions, Change Orders, Editor, Ticket Work, Legacy Move (`14` test files): **333/333 passed** (with `--testTimeout=30000` for remote DB round trips; `invoices.integration.test.ts` migration replay updated to include `0127_progress_billing.sql`).
- Invoice Email, Payments, Photos, QBO, Surcharge, Monthly Run, Monthly Delivery, Monthly Review (`8` test files): **112/112 passed**.
- Snow Billing SB1–SB5 (`7` test files): **33/33 passed**.
- Note: `invoiceMonthly.schedule.integration.test.ts` has a pre-existing failure on `run.exceptions[0].reasons` introduced by IC17 (`6f3a00af`), unrelated to PB1.

### Typecheck
- `pnpm run typecheck:libs`: Passed with 0 errors.
- All new and modified PB1 files have 0 TypeScript errors (`artifacts/api-server` and `artifacts/highplains-crm` carry pre-existing unrelated strict-mode errors in untouched files such as `src/auth.ts`, `src/routes/routes.ts`, and `src/shared/schema.ts`).

### Publish Confirmation
- **Nothing was published.** No production database writes or deployments were performed.
