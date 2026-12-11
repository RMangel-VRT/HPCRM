# Snow Billing · Slice SB1 Verification Report

**Task:** SB1 — Storm steps, log mode, and per-stop work entry  
**Date:** 2026-12-11  
**Publishing / Production status:** Nothing was published. No production database writes were made.

## 1. Changed & Added Files

### Migration & Schema
- `.migration-backup/migrations/0119_snow_stop_work.sql` (new)
- `lib/db/src/schema/schema.ts`
- `artifacts/highplains-crm/src/shared/schema.ts`

### Shared Contracts & OpenAPI Codegen
- `lib/db/src/snowPlanContracts.ts` (`coverageMismatches` ice-melt fix)
- `lib/db/src/snowRunContracts.ts` (`STORM_ENTRY_MODES`, `OUR_CREW_TEAM_ID`, `work` action, nullable `teamId`, `computeSuggestedHours`, work/ice-melt `runImpactTotals`)
- `lib/api-spec/openapi.yaml`
- `lib/api-client-react/src/generated/api.schemas.ts` (regenerated)
- `lib/api-zod/src/generated/**` (regenerated)

### Backend
- `artifacts/api-server/src/services/snowRuns.ts`
- `artifacts/api-server/src/routes/snowRuns.ts`

### Frontend & Translations
- `artifacts/highplains-crm/src/lib/snowRun.ts`
- `artifacts/highplains-crm/src/components/snow/StopWorkLanes.tsx` (new)
- `artifacts/highplains-crm/src/components/snow/runSheetBits.tsx`
- `artifacts/highplains-crm/src/pages/NewSnowEvent.tsx`
- `artifacts/highplains-crm/src/pages/SnowEventDetail.tsx`
- `artifacts/highplains-crm/src/i18n/locales/en.ts`
- `artifacts/highplains-crm/src/i18n/locales/es.ts`

### Tests
- `artifacts/api-server/src/routes/snowPlan.integration.test.ts` (updated ice-melt coverage expectations)
- `artifacts/api-server/src/routes/snowSB1.integration.test.ts` (new)
- `artifacts/highplains-crm/src/pages/__tests__/snowSB1.rendered.test.tsx` (new)

## 2. Migration & Schema Parity Proof

1. Applied `.migration-backup/migrations/0119_snow_stop_work.sql` **twice** against the development database to verify idempotency:
   - Added `snow_events.entry_mode text NOT NULL DEFAULT 'run_sheets'` with `snow_events_entry_mode_check`.
   - Dropped `NOT NULL` on `snow_run_stops.team_id` and added partial unique index `snow_run_stops_event_our_crew_customer_key` on `(snow_event_id, customer_id) WHERE team_id IS NULL`.
   - Dropped narrow `snow_run_stops_times_check` and added widened `snow_run_stops_times_v2_check` allowing `status = 'done'` without clock times when `entered_by_office` is true.
   - Created `snow_stop_work` with company/stop/user FKs, method/people/hours CHECK constraints, `(stop_id, method)` unique constraint, and `(company_id, stop_id)` index.
2. Verified full catalog parity via `pnpm --filter @workspace/scripts run check-schema-drift`:
   - `Schema is in sync with Drizzle declarations.`
   - `Disposable declarations match the verified Development logical catalog.`

## 3. Test Counts Against Baseline

| Suite | Baseline | After SB1 | Delta |
| --- | --- | --- | --- |
| API Server snow tests (`snow`, `snowRoster`, `snowPlan`, `snowRuns`, `snowSB1`) | 4 files, 58 passed | 5 files, 62 passed | +1 file, +4 tests |
| CRM snow tests (`snowPlan`, `snowSN2`, `snowSN5`, `snowSB1`, `SnowPlan`, `SnowSN1`, `PlanDrawer`, `SnowMapButtons`) | 7 files, 61 passed | 8 files, 63 passed | +1 file, +2 tests |

All 125 snow tests pass (0 failures).

## 4. Typecheck & Build Delta

- `pnpm --filter @workspace/api-spec run codegen` (`orval` + `pnpm -w run typecheck:libs`): **0 errors**.
- `artifacts/highplains-mobile`, `artifacts/mockup-sandbox`, `scripts`: **0 errors**.
- `artifacts/api-server` and `artifacts/highplains-crm`: **0 errors in any SB1-modified or snow file** (only pre-existing unrelated baseline errors remain in untouched files).
- `artifacts/api-server` esbuild production bundle (`dist/index.mjs`): built cleanly; server listening on port 8080.
- `artifacts/highplains-crm` Vite dev transform: `SnowEventDetail.tsx` (200) and `StopWorkLanes.tsx` (200) verified cleanly.
- Signed-in browser UI note: automated preview capture is unauthenticated (login-gated); interactive end-to-end UI flows including the Dec 2 Aspen Townhomes fixture (`Our crew · Hand · 8 people · 6 hr · 400 lb`) were verified via rendered React Testing Library tests (`snowSB1.rendered.test.tsx`) and real-DB integration tests (`snowSB1.integration.test.ts`).

## 5. Production & Publishing Confirmation

- Nothing was published.
- No writes were made to the production database.
