# Storm run sheets and labor — handoff

## Delivered

- Shared server preview/build logic evaluates contract/override/unstated triggers, ice-melt companions, and stable timing priorities.
- Storm stops preserve order, priority, scope and site-note snapshots. Raising depth appends stops/methods; lowering depth and later plan reorders never remove or reorder saved stops.
- Transactional office/team actions enforce company and season ownership, team methods, one on-site stop per sheet, locked-event protection and attributed audit entries.
- `syncImpactsFromRunSheet()` is the sole automatic services/labor/material mirror. Explicit `run_sheet_managed` provenance protects hand-added impacts, including properties subsequently put on a sheet. Already-ticketed impacts remain untouched.
- Generate Tickets retains its Invoice Center gate and existing ticket content, but only accepts completed/skipped managed properties; manual impacts remain eligible. Generation and locking share the run-sheet transaction lock.
- CRM creation preview, Running card, readiness notice, team cards, run sheets, below-trigger additions, one-offs, labor column and log use existing components and English/Spanish text. Paper subcontractor sheets include print/text output and the company phone.
- Future-mobile reads and actions use the existing session/bearer authentication boundary. The current-user response contains only the user's linked team, not private roster or insurance data. No mobile UI was added.
- Polling, focus refresh and active-company request/cache binding cover the new live storm views.

## Migration and ownership

Allocated **`0112_snow_run_sheets.sql`**, the next unused number after the merged predecessor's `0111`. The dated example number was not reserved or reused.

The additive, guarded migration was applied twice against synthetic Development fixtures. Both schema declarations include the metadata, stop/log tables, provenance flag and expanded service values. Development schema drift, required SQL objects and full disposable declaration parity all passed. No functions or triggers were added.

No production writes, publication, historical-event/customer backfill, standing-crew changes or campaign-team changes were performed. Audit entries are append-only through the application; deleting an unlocked event cascades its history, preserving the existing event-delete behavior.

Depth rebuilds reject an incompatible moved stop transactionally rather than silently adding a method its destination cannot run. The office can move it to a compatible team before retrying. A user linked to multiple teams receives an explicit assignment-conflict response instead of a silently chosen sheet.

## Endpoints

New:

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/snow-events?preview=<JSON>` | Read-only preview using the same builder as creation |
| GET | `/api/snow/running` | Latest unlocked storm with sheets and current-season readiness |
| GET | `/api/snow-events/:id/run-sheets` | Ordered team sheets, below-trigger stops and progress |
| POST | `/api/snow-events/:id/run-stops` | Reasoned one-off or below-trigger Add anyway |
| PATCH | `/api/snow/run-stops/:id` | One validated arrive/leave/times/skip/move/up/ice action |
| GET | `/api/snow-events/:id/log` | Read-only attributed storm history |
| GET | `/api/snow/my-run-sheet` | Latest unlocked event, restricted to the user's linked team |

Existing storm creation/update, impacts, Generate Tickets, Lock and Delete now pass through the Snow router's shared company/event transaction boundary. Superseded write handlers were removed from the legacy route file. Legacy attachments and customer-history reads remain unchanged.

## Verification

- **79 distinct server cases passed:** 63 predecessor Snow/plan/roster/trigger cases, plus 16 SN5 integration cases, run across the following commands:
  - `pnpm --filter @workspace/api-server exec vitest run src/routes/snowRuns.integration.test.ts src/routes/snowPlan.integration.test.ts src/routes/snowRoster.integration.test.ts src/routes/snow.integration.test.ts src/lib/snowTriggerDepths.test.ts` — 74 passed before the additional cases.
  - `pnpm --filter @workspace/api-server exec vitest run src/routes/snowRuns.integration.test.ts` — 13 passed, including actual completion-gated ticket generation and Colorado season selection.
  - `pnpm --filter @workspace/api-server exec vitest run src/routes/snowRuns.integration.test.ts -t 'NULL-incomplete'` — the subsequently added real-database NULL/FK constraint case passed.
  - Final `pnpm --filter @workspace/api-server exec vitest run src/routes/snowRuns.integration.test.ts` — **16 passed**, including two moved-stop regressions with source/destination team iteration reversed. Expansions now update the rebuild's working set, retaining the full methods/scope-note union and mirrored services when both teams gain triggered methods in one increase.
- **42 client cases passed:** `pnpm --filter @workspace/highplains-crm exec vitest run --config vitest.config.ts src/pages/__tests__/snowSN5.rendered.test.tsx src/lib/snowSN2.test.ts src/lib/snowPlan.test.ts src/pages/SnowSN1.rendered.test.tsx src/pages/SnowPlan.rendered.test.tsx src/components/snow/PlanDrawer.rendered.test.tsx`.
- `pnpm --filter @workspace/scripts run check-required-extensions` — passed.
- `pnpm --filter @workspace/scripts run check-schema-drift` — passed, including required SQL objects and disposable declaration parity.
- OpenAPI regeneration and library declaration builds — passed.
- API and CRM managed workflows restarted and served successfully.
- One signed-in browser journey confirmed numeric live preview, storm creation, arrival/leave, persisted office-entered **1.50 h**, matching affected-property labor and audit history, additive depth increase, team switching, paper print output and text copying with the company phone. All synthetic fixtures and login credentials were cleaned up.
- That pass found a long-team-name header overlap at 1440px. The title now wraps independently of the fixed-width switcher; the print-only page also suppresses the decorative background. The seven SN5 rendered tests passed again after these CSS-only fixes. The functional journey was not unnecessarily repeated; the OS print dialog itself was not automated.

### Typecheck baseline, not a clean root build

| Check | Before | After | Result |
|---|---:|---:|---|
| Root `pnpm run typecheck` | 585 diagnostics | 576 diagnostics | Still fails in the pre-existing API/CRM-stub baseline |

Comparing normalized file/message diagnostics, **no new root errors remain**. Removing superseded legacy handlers removed nine existing return-path diagnostics. The root command stops at the API package, so it is not evidence of clean downstream packages.

A separate CRM typecheck reports **183 diagnostics**, with none in the new/changed Snow implementation. Existing errors include unchanged return paths in `App.tsx`, untyped callbacks elsewhere and the older `ScopeEditor.sc22.test.tsx` fixture missing its snow-trigger props. These unrelated failures were not hidden, weakened or fixed as part of SN5.

Raw logs are retained in ignored `generated-artifacts/sn5/`: `typecheck-before.log`, `typecheck-after.log`, `typecheck-final.log`, `crm-typecheck.log`, `api-tests.log`, `sn5-final-tests.log`, `moved-union-tests.log`, `db-check-tests.log`, `ui-tests.log`, `ui-post-layout.log`, `schema-check.log` and `codegen.log`.

## Changed files

Handwritten implementation, configuration and tests:

- `.migration-backup/migrations/0112_snow_run_sheets.sql`
- `lib/db/src/schema/schema.ts`
- `lib/db/src/snowRunContracts.ts`
- `artifacts/api-server/src/routes/routes.ts`
- `artifacts/api-server/src/routes/snow.ts`
- `artifacts/api-server/src/routes/snowRuns.ts`
- `artifacts/api-server/src/routes/snowRuns.integration.test.ts`
- `artifacts/api-server/src/services/snowRuns.ts`
- `artifacts/highplains-crm/src/shared/schema.ts`
- `artifacts/highplains-crm/src/App.tsx`
- `artifacts/highplains-crm/src/index.css`
- `artifacts/highplains-crm/src/lib/snowRun.ts`
- `artifacts/highplains-crm/src/components/snow/runSheetBits.tsx`
- `artifacts/highplains-crm/src/pages/NewSnowEvent.tsx`
- `artifacts/highplains-crm/src/pages/SnowEventsList.tsx`
- `artifacts/highplains-crm/src/pages/SnowEventDetail.tsx`
- `artifacts/highplains-crm/src/pages/SnowRunSheet.tsx`
- `artifacts/highplains-crm/src/pages/__tests__/snowSN5.rendered.test.tsx`
- `artifacts/highplains-crm/src/i18n/locales/en.ts`
- `artifacts/highplains-crm/src/i18n/locales/es.ts`
- `docs/ownership/data-ownership-map.md`
- `docs/snow/SN5-handoff.md`
- `lib/api-spec/openapi.yaml`

Generated API contracts:

- `lib/api-client-react/src/generated/api.ts`
- `lib/api-client-react/src/generated/api.schemas.ts`
- `lib/api-zod/src/generated/api.ts`
- `lib/api-zod/src/generated/types/index.ts`
- `lib/api-zod/src/generated/types/listSnowStormsParams.ts`
- `lib/api-zod/src/generated/types/snowRunActionResult.ts`
- `lib/api-zod/src/generated/types/snowRunProgress.ts`
- `lib/api-zod/src/generated/types/snowRunSheets.ts`
- `lib/api-zod/src/generated/types/snowRunStop.ts`
- `lib/api-zod/src/generated/types/snowRunStopAction.ts`
- `lib/api-zod/src/generated/types/snowRunStopActionAction.ts`
- `lib/api-zod/src/generated/types/snowRunStopInput.ts`
- `lib/api-zod/src/generated/types/snowRunStopInputMethod.ts`
- `lib/api-zod/src/generated/types/snowRunStopScopeNotes.ts`
- `lib/api-zod/src/generated/types/snowRunStopStatus.ts`
- `lib/api-zod/src/generated/types/snowRunTeam.ts`
- `lib/api-zod/src/generated/types/snowRunTeamSubcontractor.ts`
- `lib/api-zod/src/generated/types/snowRunningStorm.ts`
- `lib/api-zod/src/generated/types/snowRunningStormReadiness.ts`
- `lib/api-zod/src/generated/types/snowStorm.ts`
- `lib/api-zod/src/generated/types/snowStormInput.ts`
- `lib/api-zod/src/generated/types/snowStormInputSnowRange.ts`
- `lib/api-zod/src/generated/types/snowStormInputTiming.ts`
- `lib/api-zod/src/generated/types/snowStormLogEntry.ts`
- `lib/api-zod/src/generated/types/snowStormStatus.ts`
- `lib/api-zod/src/generated/types/snowStormTiming.ts`
