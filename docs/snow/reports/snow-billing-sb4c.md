# Snow Billing · Slice SB4c verification report

**Date:** December 15, 2026
**Scope:** Limit NOAA storm weather pulls and Storm summary paragraphs to serviced properties only, give accumulation-check-only snow invoices a single configurable fixed memo wording (`snow_billing_settings.accumulation_check_memo`), format all snowfall inch figures with one decimal place (`6.0"` instead of `6"`), and treat only lump-sum units (`lot`, `ls`, `l.s.`, `job`, `lump sum`) as `%` inputs in the PB2 Bill work completed dialog.
**Migration:** `.migration-backup/migrations/0128_snow_billing_check_memo.sql` (applied to Development DB; `check-schema-drift`, `check-required-sql-objects`, and `check-declaration-parity` all pass).
**Published / production writes:** None.

## Changed files

- `.migration-backup/migrations/0128_snow_billing_check_memo.sql` — adds `accumulation_check_memo` to `snow_billing_settings` with the agreed default wording.
- `lib/db/src/schema/schema.ts`, `artifacts/highplains-crm/src/shared/schema.ts` — mirrored `accumulationCheckMemo`.
- `lib/db/src/snowBillingPricing.ts`, `lib/db/src/snowBillingContracts.ts` — added `DEFAULT_ACCUMULATION_CHECK_MEMO` and extended `snowBillingSettingsPatchInput` with optional `accumulationCheckMemo` and `snowEventId`.
- `artifacts/api-server/src/services/snowStormSummary.ts` — removed the `check` variant and contract trigger clause; added `formatSnowfallInches` so all snowfall inch figures always print with one decimal place.
- `artifacts/api-server/src/services/snowStormWeather.ts` — restricted `refreshStormWeather` to serviced properties only (done stop or `service`/`ice_melt` line); skips NOAA/ACIS calls for check-only properties and deletes stale check-only weather rows unless that customer's storm invoice is already `issued`.
- `artifacts/api-server/src/services/snowBilling.ts` — included `accumulationCheckMemo` in settings and review payloads, assigned fixed `accumulationCheckMemo` on check-only snow invoices (keeping weather summaries on serviced and service+check invoices), logged wording changes on the storm, and synced wording edits to check-only draft invoices without modifying issued invoices.
- `lib/api-spec/openapi.yaml` + regenerated `lib/api-client-react/` and `lib/api-zod/`.
- `artifacts/highplains-crm/src/components/snow/StormReviewPanel.tsx`, `artifacts/highplains-crm/src/lib/snowRun.ts`, `artifacts/highplains-crm/src/i18n/locales/en.ts`, `artifacts/highplains-crm/src/i18n/locales/es.ts` — replaced check-row weather boxes with the top-of-section fixed wording note, added the admin-only Edit wording dialog, kept per-row check photo slots, and restricted the "Create anyway?" weather warning list to serviced customers.
- `artifacts/highplains-crm/src/lib/projectBilling.ts` — updated `isLumpSumLine` to check only lump-sum units (`lot`, `ls`, `l.s.`, `job`, `lump sum`, case-insensitive), so `1 EA` items use a quantity input.
- Tests: `snowStormSummary.test.ts`, `snowSB4.integration.test.ts`, `snowSB4a.integration.test.ts`, `snowSB4b.integration.test.ts`, `snowSB4c.integration.test.ts`, `StormReviewPanel.sb4c.rendered.test.tsx`, `ProjectBilling.pb2.rendered.test.tsx`.

## Verification

- `pnpm --filter @workspace/scripts run migrate` + `check-schema-drift` + `check-required-sql-objects` + `check-declaration-parity`: all passed.
- `pnpm --filter @workspace/api-spec run codegen` (including `typecheck:libs`): passed with 0 errors.
- Backend Vitest (`noaaWeather`, `snowStormSummary`, `snowSB1`, `snowSB2`, `snowSB3`, `snowSB4`, `snowSB4a`, `snowSB4b`, `snowSB4c`, `snowSB5`): 10/10 files, 49/49 tests passed.
- Frontend Vitest (`StormReviewPanel.sb4c.rendered.test.tsx`, `ProjectBilling.pb2.rendered.test.tsx`): 2/2 files, 12/12 tests passed.
- Typecheck: 0 errors in all changed and added files across `lib/`, `api-server`, and `highplains-crm`.
- Both API Server and High Plains CRM web workflows restarted cleanly.
- Nothing was published and no production database writes were made.
