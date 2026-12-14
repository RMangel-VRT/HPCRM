# Snow Billing · Slice SB4a verification report

**Date:** December 14, 2026
**Scope:** Replace NCEI `global-hourly`/`search/v1` with streaming NOAA GHCNh yearly PSV archive and cached station list, memoize per-run station downloads with 4-way property concurrency and non-fatal ACIS snowfall failures, add rain/rain-to-snow storm summary wording, make `POST /billing/build` and `POST /weather/refresh` non-blocking with storm-level `weather_status` and 5-second Review polling, and add `PATCH /api/snow-events/:id/dates` to correct dates on locked uninvoiced storms.
**Migration:** `.migration-backup/migrations/0123_snow_event_weather_status.sql` (applied to Development DB; `check-schema-drift`, `check-required-sql-objects`, and `check-declaration-parity` all pass).
**Published / production writes:** None.

## NOAA endpoints called

- `https://api.weather.gov/points/{lat},{lng}` and station list URL (NWS nearest stations, cached 30 days)
- `https://api.weather.gov/stations/{id}/observations?start=...&end=...` (NWS hourly observations within last 7 days)
- `https://www.ncei.noaa.gov/oa/global-historical-climatology-network/hourly/doc/ghcnh-station-list.csv` (GHCNh station list, US rows within ~1.2° cached 30 days under `lat4 = 999.0000, lng4 = 999.0000`)
- `https://www.ncei.noaa.gov/oa/global-historical-climatology-network/hourly/access/by-year/{YYYY}/psv/GHCNh_{GHCN_ID}_{YYYY}.psv` (GHCNh hourly archive streamed line by line with 60s timeout for dates older than 7 days)
- `https://data.rcc-acis.org/MultiStnData` (ACIS daily snowfall; failures are non-fatal and recorded in `errorMessage`)

Repo-wide check confirmed zero remaining references to `global-hourly` or `search/v1`.

## Changed files

- `.migration-backup/migrations/0123_snow_event_weather_status.sql` — adds `weather_status` (`idle | running | done | failed`, default `idle`) and `weather_status_at` to `snow_events`.
- `lib/db/src/schema/schema.ts`, `artifacts/highplains-crm/src/shared/schema.ts` — mirrored `weatherStatus`/`weatherStatusAt` and widened `weatherStationCache` JSONB type for optional `icao`.
- `lib/db/src/snowBillingContracts.ts` — added `snowEventDatesPatchInput`.
- `artifacts/api-server/src/services/noaaWeather.ts` — replaced NCEI `global-hourly` / `search/v1` with GHCNh station list caching (`resolveGhcnhStation`), streaming line-by-line PSV parsing by header name (`parseGhcnhPsvStream`, 60s timeout, multi-year crossing, `FM15` preference, `raining` + `snowing`, `precipMm`).
- `artifacts/api-server/src/services/snowStormSummary.ts` — added rain-changed-to-snow, rain-and-snow-mixed, and rain-only sentences while preserving observer snowfall inches.
- `artifacts/api-server/src/services/snowStormWeather.ts` — added `claimStormWeatherRefresh` (409 on concurrent run), `triggerStormWeatherRefreshInBackground`, `readStormWeatherWithStatus`, per-run Promise memoization for `nearestStations` and `hourlyObservations`, 4-at-a-time concurrency, and non-fatal ACIS failure handling.
- `artifacts/api-server/src/services/snowBilling.ts`, `artifacts/api-server/src/routes/snowBilling.ts` — made `POST /billing/build` respond immediately and trigger background weather refresh, made `POST /weather/refresh` return `202`, added `X-Weather-Status` / `X-Weather-Status-At` headers to `GET /weather`, added `PATCH /api/snow-events/:id/dates` (locked uninvoiced only, 409 once invoiced, recomputes `season_id`, logs reason, rebuilds unedited lines, flags edited/added lines with `storm_date_changed`), and included `eventStartDateTime`, `eventEndDateTime`, `weatherStatus`, `weatherStatusAt` in review payload.
- `lib/api-spec/openapi.yaml` + regenerated `lib/api-client-react/` and `lib/api-zod/`.
- `artifacts/highplains-crm/src/components/snow/StormReviewPanel.tsx`, `StormSummaryBox.tsx`, `artifacts/highplains-crm/src/lib/snowRun.ts`, `en.ts`, `es.ts` — 5-second weather polling while running, "Pulling weather from NOAA…" and "Waiting for weather" without red pill, `errorMessage` display under error pill, `storm_date_changed` flag badge, and "Change dates" dialog.
- Tests: `noaaWeather.test.ts`, `snowStormSummary.test.ts`, `snowSB4.integration.test.ts`, `snowSB4a.integration.test.ts`.

## Verification

- `pnpm --filter @workspace/api-spec run codegen` (including `typecheck:libs`): passed with 0 errors.
- `pnpm --filter @workspace/scripts run migrate` + `check-schema-drift` + `check-required-sql-objects` + `check-declaration-parity`: all passed.
- Vitest (`noaaWeather.test.ts`, `snowStormSummary.test.ts`, `weather.test.ts`, `snowSB1`, `snowSB2`, `snowSB3`, `snowSB4`, `snowSB4a`): 8/8 files, 35/35 tests passed.
- Typecheck: 0 errors in all changed and added files across `lib/`, `api-server`, and `highplains-crm`.
- API Server and High Plains CRM web workflows restarted cleanly.
- Nothing was published and no production database writes were made.
