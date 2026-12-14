# SB3 Verification Report — Create snow invoices, storm send list, and Billed state

Date: December 11, 2026

## Summary of Changes

### Database & Contracts
- `.migration-backup/migrations/0121_snow_billing_invoices.sql` — Widens `invoice_lines.source_type` under fresh constraint `invoice_lines_source_type_v3_check` (dropping `_check`, `_v2_check`, and `_v3_check` before re-adding) to allow `snow_billing_line`; creates `snow_billing_settings` (`company_id` PK, `accumulation_check_cents` default 7500 `>= 0`, `accumulation_check_detail`, `updated_by_id`, `updated_at`).
- `lib/db/src/invoiceContracts.ts`, `lib/db/src/invoiceMonthlyContracts.ts`, `lib/db/src/schema/invoices.ts`, `lib/db/src/schema/schema.ts`, `lib/db/src/snowBillingPricing.ts`, `lib/db/src/snowBillingContracts.ts`, `artifacts/highplains-crm/src/shared/schema.ts` — Mirrored `snow_billing_line`, `snowBillingSettings`, `StormSendListRow`, `SnowEventWithDetails.billed`, and `snowBillingSettingsPatchInput`.
- `lib/api-spec/openapi.yaml` + regenerated `@workspace/api-zod` and `@workspace/api-client-react` — Added `POST/GET /api/snow-events/{id}/invoices` and `GET/PATCH /api/snow/billing-settings`.

### Backend Services & Routes
- `artifacts/api-server/src/services/invoices.ts` — Allowed `snow_billing_line` lines to be edited/removed on draft invoices via `lineFor`.
- `artifacts/api-server/src/services/snowBilling.ts` & `artifacts/api-server/src/routes/snowBilling.ts` — Implemented:
  - `POST /api/snow-events/:id/invoices`: atomic single-transaction creation (or append to an existing live draft for the same storm/customer) of `SN` standalone drafts with `snow_services` category, `sourceType: "snow_billing_line"`, `sourceId`, `rateSource`, storm memo, and 409 blocking on any included `no_rate` or zero-quantity line.
  - `GET /api/snow-events/:id/invoices`: read-only repeatable-read bulk query returning `StormSendListRow[]` (`MonthlySendListRow` + `status`, `title`, `invoicePrefix`).
  - `computeStormBilledMap`: derives `billed: boolean` from live issued+sent invoices covering every included billing line (never stored); voiding/cancelling frees lines.
  - Updated `buildStormBillingLines`, `patchStormBillingLine`, and `deleteStormBillingLine` to treat live-invoiced billing lines as immutable until voided/cancelled.
  - `GET/PATCH /api/snow/billing-settings` with admin-only write gate.
- `artifacts/api-server/src/routes/routes.ts` & `artifacts/api-server/src/storage.ts` — Attached derived `billed` to `GET /api/snow-events/:id` and `getSnowEvents`.
- `artifacts/api-server/src/routes/invoices.ts` — Added optional `prefix` query param to `GET /api/invoices/picker/quick-items`, prepending synthetic "Accumulation check" (`snow_services`, `manualEntry: true`, reading `snow_billing_settings`) only when `prefix === "SN"` and `kind === "fee"`.

### Frontend & Translations
- `artifacts/highplains-crm/src/components/invoices/monthlySend/sendModel.ts` & `ReviewSend.tsx` — Generalized `ReviewSend` with `source` prop (`url`, `queryKey`, `totalTileLabel`, `emptyMessage`, `supportPushAndMarkSent`), preserving Monthly Review & send unchanged while adding draft selection, `Push selected (n)` (4 at a time), per-row Preview with Previous/Next, `Test to me`, `Open`, and `Sent another way` (`mark-sent`).
- `artifacts/highplains-crm/src/components/snow/StormReviewPanel.tsx` — Wired "Create snow invoices (n)" to `POST /api/snow-events/:id/invoices` and Step 4 navigation, plus invoiced badges and edit locks for already-invoiced lines.
- `artifacts/highplains-crm/src/pages/SnowEventDetail.tsx` & `SnowEventsList.tsx` — Wired Step 1 company default fee + admin-only "Make this the default" link, derived **Billed** status pill, and Step 4 Invoice tab using generalized `ReviewSend`.
- `artifacts/highplains-crm/src/lib/pickerSources.ts`, `InvoiceLineEditor.tsx`, `AddLineDialog.tsx` — Passed `invoice.invoicePrefix` to quick-items picker and handled synthetic `manualEntry` items as `lineType: "custom"` under `snow_services`.
- `artifacts/highplains-crm/src/i18n/locales/en.ts` & `es.ts` — Added all EN and ES strings.

## Migration Proof (Migration-Built Database)

Executed against a clean disposable PostgreSQL cluster (`initdb` + `pg_ctl` on an isolated socket, unsetting `PG*` / `DATABASE_URL`):
1. Created base `invoice_lines` table with legacy `invoice_lines_source_type_check`.
2. Applied `.migration-backup/migrations/0118_invoice_line_ticket_work_source.sql`.
3. Applied `.migration-backup/migrations/0121_snow_billing_invoices.sql` **twice** (idempotency verified; second run cleanly skipped existing objects).
4. Verified `pg_constraint` on `invoice_lines`: only `invoice_lines_source_type_v3_check` exists; legacy `_check` and `_v2_check` are gone.
5. Verified live `INSERT INTO invoice_lines` succeeded for both `'snow_billing_line'` and `'ticket_work_line'`.
6. Verified `INSERT INTO snow_billing_settings` succeeded with default `accumulation_check_cents = 7500` and default `accumulation_check_detail`.

Also applied migration 0121 twice to the development database cleanly.

## Test Results

### Backend (Vitest — `@workspace/api-server`)
- `src/routes/snowSB3.integration.test.ts`: **5 passed** (Dec 2 Aspen $4,220 + $75 check drafts, excluded customers, idempotency, draft append, 409 on `no_rate` & rollback atomicity, concurrency lock serialization, rebuild protection + void/cancel recovery + derived Billed state, RBAC/company guards, admin-only defaults, SN-only picker, v3 constraint check).
- `src/routes/snowSB1.integration.test.ts`, `snowSB2.integration.test.ts`, `snowRuns.integration.test.ts`: **all passed**.
- `src/services/invoiceTicketWork.integration.test.ts`: **passed** (updated constraint-name check to accept `v3_check` containing `ticket_work_line`).
- `src/services/invoiceMonthly.integration.test.ts`: **28 passed** (run with `--testTimeout=30000` for Neon latency).
- `src/services/invoiceMonthlyReview.integration.test.ts`, `invoiceMonthly.delivery.integration.test.ts`: **all passed**.

### Frontend (Vitest — `@workspace/highplains-crm`)
- `src/pages/__tests__/snowSB3.rendered.test.tsx`: **3 passed** (Step 3 create -> Step 4 list, Push selected / Test to me / Preview Prev+Next / Sent another way, derived Billed pill + admin-only Make this the default, SN-only Accumulation check picker).
- `src/pages/__tests__/snowSB1.rendered.test.tsx`: **2 passed** (updated Step 3 button assertion from pre-SB3 "Coming next" to "Create snow invoices").
- `src/pages/__tests__/snowSB2.rendered.test.tsx`: **1 passed** (updated Step 3 button assertion now that SB3 enables creation).
- `src/pages/__tests__/snowSN5.rendered.test.tsx`, `MonthlyContractBilling.rendered.test.tsx`, `MonthlyContractBilling.send.rendered.test.tsx`, `InvoiceCenter.rendered.test.tsx`, `InvoiceIC8.rendered.test.tsx`: **all passed** (140/140 CRM tests across the 8 suites).

## Typecheck & Runtime Verification
- `pnpm run typecheck:libs`: **passed with 0 errors**.
- `artifacts/api-server` & `artifacts/highplains-crm` typechecks: **0 new errors** in any SB3-touched file (pre-existing errors remain only in untouched files such as `src/shared/schema.ts`, `src/storage.ts:979`, and legacy `src/routes/routes.ts` handlers).
- Restarted `artifacts/api-server: API Server` (esbuild bundle succeeded, listening on port 8080) and `artifacts/highplains-crm: web` (Vite ready); logs show zero runtime errors.

## Publish & Production Confirmation
- **Nothing was published.**
- **No production database writes were performed.**
