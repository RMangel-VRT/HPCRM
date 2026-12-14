# Snow Billing · Slice SB4b verification report

**Date:** December 14, 2026
**Scope:** Replace per-property ACIS calls with a single padded bounding-box ACIS `MultiStnData` call (30-second timeout, 1 retry on abort or 5xx), fix observer report date overlap against 07:00 America/Denver windows, replace single-nearest snowfall selection with area-range selection (5 mi widening to 10 mi, outlier dropping for 4+ candidates with floor of 2, partial-report fallback), update storm summary paragraphs to area-range wording without station names or distances, and update Review's source line and storm-level snowfall warning.
**Migration:** `.migration-backup/migrations/0124_snow_storm_weather_area_range.sql` (applied idempotently to Development DB; `check-required-extensions`, `check-schema-drift`, `check-required-sql-objects`, and `check-declaration-parity` all pass).
**Published / production writes:** None.

## Changed files

- `.migration-backup/migrations/0124_snow_storm_weather_area_range.sql` — adds `snowfall_low_in numeric(5,1)`, `snowfall_high_in numeric(5,1)`, `snowfall_observer_count integer`, and `snowfall_flags text[] NOT NULL DEFAULT '{}'` to `snow_storm_weather` with `IF NOT EXISTS` guards.
- `lib/db/src/schema/schema.ts`, `artifacts/highplains-crm/src/shared/schema.ts` — mirrored all four new columns on `snowStormWeather`.
- `lib/api-spec/openapi.yaml` + regenerated `lib/api-client-react/` and `lib/api-zod/` — added `snowfallLowIn`, `snowfallHighIn`, `snowfallObserverCount`, and `snowfallFlags` to `SnowStormWeather`.
- `artifacts/api-server/src/lib/companyDay.ts` — exported `companyWallTime` for DST-safe `07:00` America/Denver window bounds.
- `artifacts/api-server/src/services/noaaWeather.ts` — added `ACIS_TIMEOUT_MS` (30s), `ACIS_BBOX_PAD_DEG` (0.15°), abort/5xx single-retry support in `noaaFetch`, and optional `bbox` override in `dailySnowfall`.
- `artifacts/api-server/src/services/snowStormWeather.ts` — updated `computeSnowfallObserverDates` to check overlap against each date's `[D-1 07:00, D 07:00]` America/Denver window; replaced per-property ACIS calls in `refreshStormWeather` with one padded-bbox `dailySnowfall` call and per-property `haversineMiles` distance calculation; replaced single-nearest `selectStormSnowfall` with 5 mi → 10 mi complete-observer area-range selection, outlier dropping (4+ candidates, floor of 2), partial-report fallback (`partial_reports`), and `acis_failed` storm-level flag while preserving hourly facts.
- `artifacts/api-server/src/services/snowStormSummary.ts` — replaced the snowfall sentence with area-range, single-value, trace, trigger, and partial-report phrasing with no station names or distances.
- `artifacts/highplains-crm/src/components/snow/StormSummaryBox.tsx`, `StormReviewPanel.tsx`, `artifacts/highplains-crm/src/i18n/locales/en.ts`, `es.ts` — updated Review's source line to show observer count, radius, range, and dropped outliers; added one storm-level ACIS failure warning banner (`Snowfall reports couldn't be loaded — Refresh weather`) with English and Spanish translations.
- Tests: `snowStormSummary.test.ts`, `snowSB4.integration.test.ts`, `snowSB4a.integration.test.ts`, `snowSB4b.integration.test.ts`, `StormSummaryBox.sb4b.rendered.test.tsx`.

## Verification

- `psql "$DATABASE_URL" -f .migration-backup/migrations/0124_snow_storm_weather_area_range.sql` (run twice): applied cleanly and idempotently.
- `pnpm --filter @workspace/api-spec run codegen` (including `typecheck:libs`): passed with 0 errors.
- `pnpm --filter @workspace/scripts run check-required-extensions` + `check-schema-drift` + `check-required-sql-objects` + `check-declaration-parity`: all passed.
- Backend Vitest (`noaaWeather.test.ts`, `snowStormSummary.test.ts`, `snowSB1`, `snowSB2`, `snowSB3`, `snowSB4`, `snowSB4a`, `snowSB4b`): 8/8 files, 43/43 tests passed (including single ACIS call for 24 customers, 30s timeout + abort/5xx retry, observer date overlap, Dec 14 Aspen/Chestnut/Jewell Ridge values, 5→10 mi widening, outlier floor of 2, partial reports, and all summary variants).
- Frontend Vitest (`StormSummaryBox.sb4b.rendered.test.tsx`): 1/1 file, 2/2 tests passed.
- Typecheck: 0 errors in all SB4b-modified and newly added files across `lib/`, `api-server`, and `highplains-crm` (pre-existing unrelated errors in untouched files remain unchanged).
- API Server and High Plains CRM web workflows restarted cleanly.
- Nothing was published and no production database writes were made.
