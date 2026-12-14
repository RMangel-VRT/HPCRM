# SB4 Verification Report — NOAA Weather Everywhere & Storm Summary on Snow Invoices

Date: 2026-12-14  
Branch / Environment: Development task fork only. **Nothing was published, and no production database writes were performed.**

## NOAA Endpoints Called

All outbound requests use `User-Agent: HighPlainsCRM (info@highplainsprop.com)` and `Accept: application/geo+json`, with a 10-second timeout enforced through body read and one retry on HTTP 5xx. All outbound HTTP calls run outside PostgreSQL transactions.

1. **NWS Points & Observation Stations (cached 30 days in `weather_station_cache` by 4-decimal lat/lng)**
   - `GET https://api.weather.gov/points/{lat4},{lng4}`
   - `GET {properties.observationStations}` (e.g. `https://api.weather.gov/gridpoints/{office}/{x},{y}/stations`)
2. **NWS Recent Hourly Observations (dates within the last 7 days)**
   - `GET https://api.weather.gov/stations/{stationId}/observations?start={iso}&end={iso}`
3. **NCEI Global Hourly Fallback (dates older than 7 days)**
   - `GET https://www.ncei.noaa.gov/access/services/search/v1/data?dataset=global-hourly&startDate={iso}&endDate={iso}&bbox={north},{west},{south},{east}&limit=10` (resolves 11-digit USAF-WBAN station IDs)
   - `GET https://www.ncei.noaa.gov/access/services/data/v1?dataset=global-hourly&stations={ids}&startDate={iso}&endDate={iso}&format=json&dataTypes=TMP,DEW,WND,OC1,MW1,AW1,CALL_SIGN` (filtered to exact ICAO `CALL_SIGN` match)
4. **ACIS Daily Snowfall (CoCoRaHS / COOP / airport observers)**
   - `POST https://data.rcc-acis.org/MultiStnData` (`±0.25°` bbox, `elems: [{ name: "snow" }]`, `meta: ["name", "ll", "sids"]`)

## Open-Meteo Removal Check

- Removed all Open-Meteo weather code and obsolete helpers/tests (`weatherHourMatch.ts`, `weatherHourMatch.test.ts`).
- Repo-wide grep (`rg -i 'open-meteo' artifacts/ lib/`) returned zero matches (also enforced in `artifacts/api-server/src/routes/weather.test.ts`).

## Database Migration & Schema Parity

- Added `.migration-backup/migrations/0122_noaa_weather_and_storm_summary.sql` (`CREATE TABLE IF NOT EXISTS weather_station_cache` and `CREATE TABLE IF NOT EXISTS snow_storm_weather`).
- Applied twice against the development database cleanly (idempotent).
- Mirrored in `lib/db/src/schema/schema.ts` and `artifacts/highplains-crm/src/shared/schema.ts`.
- Updated `lib/api-spec/openapi.yaml` and ran `pnpm --filter @workspace/api-spec run codegen`.

## Automated Tests & Typecheck

- **SB4 + Snow (SB1–SB4) + Weather suites (9 files, 62 tests — all passed):**
  - `src/services/noaaWeather.test.ts`
  - `src/services/snowStormSummary.test.ts`
  - `src/routes/weather.test.ts`
  - `src/lib/weatherLocation.test.ts`
  - `src/routes/snowSB1.integration.test.ts`
  - `src/routes/snowSB2.integration.test.ts`
  - `src/routes/snowSB3.integration.test.ts`
  - `src/routes/snowSB4.integration.test.ts`
  - `src/lib/snowTriggerDepths.test.ts`
- **Invoice Center & Document Render suites (10 files — all passed):**
  - `src/services/invoiceQboBody.test.ts` (including 1,000-char `CustomerMemo` cap with `"…"`)
  - `src/services/invoiceMath.test.ts`
  - `src/services/invoiceFeature.test.ts`
  - `src/services/outgoingEmail/invoiceEmail.test.ts` (confirms email body is unchanged)
  - `src/services/documents/invoiceModel.test.ts`
  - `src/services/documents/invoiceSections.test.ts`
  - `src/routes/invoices.test.ts`
  - `src/services/invoiceEditor.integration.test.ts` (sequential `--maxWorkers=1`)
  - `src/services/invoiceEmail.integration.test.ts` (sequential `--maxWorkers=1`)
  - `src/services/documents/render.test.ts` (sequential `--maxWorkers=1`)
- **Typecheck (`pnpm run typecheck`):**
  - Zero TypeScript errors across `artifacts/highplains-crm`, `lib/db`, `lib/api-client-react`, `lib/api-zod`, and all SB4-modified/added files in `artifacts/api-server` (remaining errors in `artifacts/api-server` are pre-existing in unrelated files).

## Live NOAA & Dev Verification Notes

- Verified live calls against all four NOAA endpoints for Thornton / Loveland, CO coordinates:
  - NWS nearest 5 stations (`KBJC`, `KEIK`, `KBKF`, `KDEN`, `KBDU`) and recent reading (`24.8°F`, `9.2 mph`, `Broomfield / Jeffco, 7.8 mi`).
  - NCEI `search/v1/data` + `data/v1` historical hourly fallback (`43` observations for `KBJC`).
  - ACIS `MultiStnData` daily snowfall (`134` observer stations, nearest `THORNTON 1.1 SW` at `0.4 mi`).
- Verified `snowSB4.integration.test.ts` end-to-end against real PostgreSQL: per-customer failure isolation, edited summary preservation on weather refresh, `Reset to generated`, SN draft `memo` population on invoice creation, live draft `memo` sync on subsequent Review edits, and immutability of issued invoice `memo`.
- Note on dev DB fixture: the forked dev database contained `0` rows in `snow_events` at verification time, so Dec 2 storm verification was executed via the real-Postgres SB4 integration test (Aspen + accumulation-check + blank-address property) plus live NOAA endpoint verification. Signed-in UI for Step 3 (Review) was not visually captured in the unauthenticated screenshot browser.
- **Publishing status:** Not published; no production database changes.
