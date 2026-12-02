# Multiple teams per service — handoff

## Delivered

- A property/service can have several distinct seasonal teams, each with its own need identity and scope note. Trigger override and reason remain shared by the service.
- Whole-set saves reserve exact method/team matches first, then pair same-method leftovers in stable creation/ID order. Unmatched old rows are deleted before updates/inserts, avoiding transient partial-index conflicts while retaining ordinary-save and single-team-replacement identities.
- Chip assignments reject an already-assigned destination with **409**, **“That team already does this service here.”** No rows are merged or changed.
- Copy-forward retains the first stable row per mapped method/team, collapses unmapped rows, and omits a blank when that method has an assigned destination. Team deletion removes redundant needs before the existing SET NULL behavior retains sole needs.
- The existing drawer groups team/note rows beneath a shared trigger/reason, supports adding/removing teams and validates duplicates, blank mixtures and the 30-need limit locally. Its serialized save queue, company binding, revision-aware conflict rollback and board read-after-write barriers remain intact. Removed saved rows retain typed notes for conflict restoration.
- Board chips use their own need IDs. Whole-card moves carry only source queue/lane needs, skip destination-owned methods and preserve all other rows. The property table lists every team and per-team note with the shared trigger. New wording is supplied in English and Spanish.
- Readiness, route membership reconciliation, run-sheet building and impact calculations retain their existing logic; integration evidence confirms two plow teams receive separate route/run stops and their labor is summed with a deduplicated service union.

## Migration and endpoints

Allocated **`0115_snow_multiple_teams.sql`**, the next unused migration after `0114`.
It drops only the expressly approved constraint
`snow_plan_needs_season_customer_method_key`, then creates guarded partial unique
indexes for assigned method/team rows and unassigned method rows. No columns
were dropped, renamed or retyped, and the migration performs no data rewrite.
Both schema declarations and the ownership map match.

**No new endpoints or URL changes.** The existing property-needs PUT now accepts
up to 30 needs with the specified duplicate-team, empty-row and shared-trigger
messages. The chip PATCH adds the specified duplicate-destination conflict.
Existing copy-forward and team DELETE paths handle multi-team collisions.

The migration was exercised on Development and twice against a transaction-local
temporary table containing synthetic SN4-shaped data, with retained row/ID/note
assertions and rejection checks for both partial unique indexes. All customer
test writes were isolated synthetic fixtures; no production writes, publication,
real-customer backfills, mobile changes or changes to Generate Tickets, Lock,
Delete-storm, invoicing or run-sheet building rules were made.

## Verification

- **85 distinct server tests passed:** 68 across Snow plan, run sheets, Snow shell
  and trigger-depth suites, plus 17 roster integration tests.
  - `pnpm --filter @workspace/api-server exec vitest run --no-file-parallelism src/routes/snowPlan.integration.test.ts src/routes/snowRuns.integration.test.ts src/routes/snow.integration.test.ts src/lib/snowTriggerDepths.test.ts`
  - `pnpm --filter @workspace/api-server exec vitest run --no-file-parallelism src/routes/snowRoster.integration.test.ts`
  - An initial parallel pass hit the pre-existing roster foreign-link test's
    five-second network timeout; all assertions passed on the isolated rerun,
    without changing the timeout or assertions.
- **51 distinct client tests passed:** 25 focused Snow plan helper/drawer/page
  cases and 26 predecessor roster/shell/run-sheet cases.
  - `pnpm --filter @workspace/highplains-crm exec vitest run --config vitest.config.ts src/lib/snowPlan.test.ts src/components/snow/PlanDrawer.rendered.test.tsx src/pages/SnowPlan.rendered.test.tsx`
  - `pnpm --filter @workspace/highplains-crm exec vitest run --config vitest.config.ts src/pages/__tests__/snowSN5.rendered.test.tsx src/lib/snowSN2.test.ts src/pages/SnowSN1.rendered.test.tsx`
- Required PostgreSQL extensions, schema drift, required SQL objects and disposable declaration parity passed.
- Shared declaration refresh ran through the canonical root command.
- API and CRM managed workflows restarted successfully. Both changed JSX modules returned HTTP 200 through Vite's actual transform pipeline.
- One populated, signed-in browser journey confirmed two plow-team rows and
  per-team notes with a shared override/reason, persistence and ID retention
  after reload, property-table/board rendering, the exact duplicate-destination
  409 with no changes, a second-row-only chip move, a source-lane card move
  skipping a destination-owned service, and second-row removal retaining the
  first ID. Synthetic company, user and all dependent fixtures were deleted.
  No runtime or server 5xx errors occurred.
- A final rendered regression additionally verifies a rejected team change
  restores newly saved draft rows and their latest typed notes before database
  IDs have refetched. Stable local row identities and successful-save snapshots
  complement the existing saved-need IDs. This narrow conflict follow-up was
  checked with rendered tests rather than repeating the full browser journey.

### Typecheck baseline

| Check | Before | After | Interpretation |
|---|---:|---:|---|
| Root `pnpm run typecheck` | 575 | 575 | Existing failures remain; no added or removed normalized file/message diagnostics |
| Separate CRM typecheck | — | 183 | No diagnostics in the changed Snow implementation or tests |

The failing root baseline was not weakened or “fixed” through unrelated edits.
Raw verification logs remain in ignored `generated-artifacts/sn6/`:
`typecheck-before.log`, `typecheck-after.log`, `crm-typecheck.log`,
`server-tests.log` (initial parallel attempt), `roster-tests.log`,
`server-final.log`, `client-tests.log`, `predecessor-client.log` and
`schema-check.log`. These generated logs are local evidence, not deployable assets.

## Changed files

- `.migration-backup/migrations/0115_snow_multiple_teams.sql`
- `lib/db/src/schema/schema.ts`
- `lib/db/src/snowPlanContracts.ts`
- `artifacts/api-server/src/services/snowPlan.ts`
- `artifacts/api-server/src/routes/snowRoster.ts`
- `artifacts/api-server/src/routes/snowPlan.integration.test.ts`
- `artifacts/api-server/src/routes/snowRoster.integration.test.ts`
- `artifacts/api-server/src/routes/snowRuns.integration.test.ts`
- `artifacts/highplains-crm/src/shared/schema.ts`
- `artifacts/highplains-crm/src/lib/snowPlan.ts`
- `artifacts/highplains-crm/src/lib/snowPlan.test.ts`
- `artifacts/highplains-crm/src/components/snow/PlanDrawer.tsx`
- `artifacts/highplains-crm/src/components/snow/PlanDrawer.rendered.test.tsx`
- `artifacts/highplains-crm/src/pages/SnowPlan.tsx`
- `artifacts/highplains-crm/src/pages/SnowPlan.rendered.test.tsx`
- `artifacts/highplains-crm/src/i18n/locales/en.ts`
- `artifacts/highplains-crm/src/i18n/locales/es.ts`
- `docs/ownership/data-ownership-map.md`
- `docs/snow/SN6-handoff.md`
- `.agents/memory/snow-handler-direction.md` (approved scope exception)
