# Snow Billing · Slice SB4d verification report

**Date:** December 16, 2026
**Scope:** Make Review work edits update the single source of truth (`snow_stop_work` and `snow_run_stops.ice_melt_lbs`) so line wording, minimums/increments, totals, and the Storm summary stay in sync in one transaction; preserve hand-edited rates and hand-edited summaries (with pending preview + Use new text / Keep mine); add "+ Add work" on Review; support legacy hand-edited quantity migration notes; add "Looks right" to dismiss `storm_date_changed`; refuse direct quantity edits on computed service/ice_melt lines.
**Migration:** `.migration-backup/migrations/0129_snow_storm_weather_pending_summary.sql` (applied to Development DB; `check-schema-drift`, `check-required-sql-objects`, and `check-declaration-parity` all pass).
**Published / production writes:** None.

## Changed files

- `.migration-backup/migrations/0129_snow_storm_weather_pending_summary.sql` — adds `pending_summary_text` to `snow_storm_weather`.
- `lib/db/src/schema/schema.ts`, `artifacts/highplains-crm/src/shared/schema.ts`, `lib/api-spec/openapi.yaml` (+ regenerated `lib/api-client-react/` and `lib/api-zod/`).
- `lib/db/src/snowBillingContracts.ts` — added `snowReviewWorkPatchInput`, `snowReviewIcePatchInput`, `snowReviewWorkCreateInput`, `dismissFlag: "storm_date_changed"` on `snowBillingLinePatchInput`, and `acceptPendingSummary` / `dismissPendingSummary` on `snowStormWeatherPatchInput`.
- `artifacts/api-server/src/services/snowStormWeather.ts` — added `regenerateCustomerStormSummaryTx` (no NOAA call; uses saved weather facts + updated work; stores newly generated text in `pending_summary_text` when `summary_edited` is true) and wired `acceptPendingSummary` / `dismissPendingSummary` in `patchStormWeatherSummary`.
- `artifacts/api-server/src/services/snowBilling.ts` — added `patchStormReviewWork`, `patchStormReviewIce`, `addStormReviewWork`, and `rebuildCustomerComputedLinesTx` (allowed on locked storms, refused with 409 once any customer line is on a live invoice, preserves edited rates, logs each Review correction on the storm, and regenerates the Storm summary in the same transaction); refused direct `quantity` edits on `service` and `ice_melt` lines with 409 `"Change people, hours or pounds instead"`; added `dismissFlag: "storm_date_changed"`; surfaced `workPeople`, `workHours`, `workCorrectedFrom`, and `primaryStopId` on Review.
- `artifacts/api-server/src/routes/snowBilling.ts` — registered `PATCH /api/snow-events/:id/billing/work/:stopWorkId`, `PATCH /api/snow-events/:id/billing/ice/:stopId`, and `POST /api/snow-events/:id/billing/work` behind `snowBillingGate` (403 for field roles).
- `artifacts/highplains-crm/src/components/snow/StormReviewPanel.tsx`, `StormSummaryBox.tsx`, `snowRun.ts`, `en.ts`, `es.ts` — replaced quantity inputs on computed service/ice_melt lines with People/Hours/Pounds inputs + read-only `= {qty} HR billed`, added "+ Add work" next to "+ Add a line", added legacy hand-edited quantity callout with one-click quarter-hour fix, added "Looks right" button for `storm_date_changed`, and added the pending summary preview with "Use new text" / "Keep mine" in `StormSummaryBox`.
- Tests: `snowSB4d.integration.test.ts`, `StormReviewPanel.sb4d.rendered.test.tsx`, plus updated `snowSB2.integration.test.ts` and `snowSB4a.integration.test.ts`.

## Verification

- `pnpm --filter @workspace/scripts run migrate` + `check-schema-drift` + `check-required-sql-objects` + `check-declaration-parity`: all passed.
- `pnpm --filter @workspace/api-spec run codegen` + `typecheck:libs`: passed with 0 errors.
- Backend Vitest (`noaaWeather`, `snowStormSummary`, `snowSB1`, `snowSB2`, `snowSB3`, `snowSB4`, `snowSB4a`, `snowSB4b`, `snowSB4c`, `snowSB4d`, `snowSB5`): all 11 suites / 50 tests passed.
- Frontend Vitest (`StormReviewPanel.sb4c.rendered.test.tsx`, `StormReviewPanel.sb4d.rendered.test.tsx`, `ProjectBilling.pb2.rendered.test.tsx`): 3/3 files, 14/14 tests passed.
- Typecheck: 0 errors in all changed and added files across `lib/`, `api-server`, and `highplains-crm`.
- Both API Server and High Plains CRM web workflows restarted cleanly.
- Nothing was published and no production database writes were made.
