# SN1 — Snow shell, seasons and equipment

## Scope and integration

Implemented the approved SN1 brief against the current main checkout. Read the
shared Snow rules and the approved clickable HTML directly; no mockup sample data
was imported. Existing Contract Center snow coverage remains unchanged. No
standing crews, campaign teams, invoicing behavior, mobile UI, private file
authorization, production data, or publication was changed.

The existing Snow event pages now share the Snow rail. Fixed Plan, Teams, People
and Equipment routes precede event detail; the first three intentionally remain
empty planning pages. New/back/cancel/detail/create/delete navigation preserves an
explicit URL season. Existing event content and Generate Tickets/Lock/Delete
handlers remain unchanged.

The selector uses existing dated Settings seasons, with a visible dates hint.
The server chooses the containing Colorado calendar season with the latest
start date, or null if there is no containing season. Explicit unavailable,
undated or other-company selections return 404, not a silent fallback. Selection
is not stored outside the URL.

Company assets own nullable snow roles. Seasonal rentals/subcontractor gear own
separate company/season-scoped rows and never become assets. Team columns are
intentionally blank. SN2's subcontractor directory does not exist yet, so the
disabled selector says “Added in SN2”; non-null subcontractor IDs are rejected.
Rental rate is free text, matching the approved rate-with-period input. The
mockup's copy-forward promise is omitted because copying is not part of SN1.

Queries carry the initiating company, have bounded staleness, and separate season
cache keys. Writes invalidate both Equipment and Snow equipment projections.
Seasonal dialogs bind saves/deletes to the company and season they opened for and
close on a company/season switch. PATCH updates preserve omitted fields.

## Migrations

- `0103_snow_shell_equipment.sql`: guarded nullable role/check, seasonal table,
  timestamps, role/ownership/date/name checks, company/season index and composite
  company/season cascade FK.
- `0104_snow_season_unique_constraint.sql`: guarded attachment of the prerequisite
  existing unique index as a UNIQUE constraint. Offline declaration replay places
  standalone indexes after foreign keys; declaring the prerequisite as a
  constraint fixes that replay without removing the company guard.

Both migrations were applied to development through the normal strict runner.
Both were replayed twice in the database regression test. Neither modifies
customer data. Existing migration filenames/checksums were not changed.
Both handwritten schema declarations and the ownership map are updated.

Publication was not attempted. As with other composite company FKs on this
project, a future owner must review the complete publication diff's prerequisite
key ordering; no staged guard removal or production workaround is authorized here.

## API contract

All new endpoints are registered in `routes/snow.ts`, with existing Snow view
and edit roles. The existing account-manager authorization projection is retained.
Responses are private/no-store and mismatched `X-Company-Id` returns 409.

| Method | Path | Behavior |
|---|---|---|
| GET | `/api/snow/season?season=<optional id>` | `{ season, seasons }`, dated same-company choices |
| GET | `/api/snow/equipment` | Same-company minimal Snow equipment projection; field managers gain no generic Equipment/file access |
| GET | `/api/snow/season-equipment?season=<id>` | Same-company, selected-season rows |
| POST | `/api/snow/season-equipment?season=<id>` | Create seasonal gear; server owns company/season/identity/timestamps |
| PATCH | `/api/snow/season-equipment/:id?season=<id>` | Scoped partial update under a row lock |
| DELETE | `/api/snow/season-equipment/:id?season=<id>` | Scoped removal |
| PATCH / DELETE | `/api/snow/season-equipment?season=<id>` | Collection aliases accept the row `id` in the JSON body |

Existing `POST /api/equipment` and `PATCH /api/equipment/:id` explicitly validate
the new role: invalid values return 400, `""` and null clear it, omission preserves
it. Other existing behavior is retained. Seasonal schema checks reject invalid
and null required roles/ownership and cross-company season links.

## Verification

- API Vitest: **6 passed**, real disposable development-company fixtures.
  Covers production equipment POST/PATCH route bodies, every role, empty/null
  clearing, omission preservation, bad-value 400, company and season CRUD
  isolation, collection aliases, no asset creation, ID/date validation,
  authorization, company-switch guards, Colorado midnight and overlapping
  seasons, no current season, and real database constraints.
- CRM Vitest: **78 passed** across Snow's 11 rendered/helper cases and the
  existing 67 navigation-configuration cases. Covers fixed routes/rail, URL
  preservation, readonly field-manager UI, warning flags, bound dialog writes,
  company-switch closure, finite freshness, and cross-view invalidation.
- Root `pnpm run typecheck`: **585 before → 585 after**, exit 2 both times.
  All reported root-run diagnostics are in the existing API check; no diagnostic
  is in the new Snow route, validation helper or integration test. Schema
  additions change some existing diagnostic message type renderings/line
  positions, not the total. The root recursive run is fail-fast.
- Separate CRM typecheck: **183 existing diagnostics**, including the two
  unchanged `App.tsx` effect-return diagnostics. No diagnostics in new
  Snow/Equipment implementation files.
- An exploratory broad navigation run also encountered four existing
  `estimatesRail.test.tsx` failures; they were reproduced without the Snow UI
  changes. The targeted Snow/navigation-configuration run above passes.
- Development table/column drift: **passed** (“Schema is in sync with Drizzle
  declarations”). Required SQL-object check: **passed**.
- Complete `pnpm --filter @workspace/scripts run check-schema-drift`:
  **blocked by three unrelated invoice-index catalog differences**:
  - Development has `invoices_draft_number_idx` and
    `invoices_issued_number_idx`, absent from this checkout's declarations.
  - This checkout declares `invoices_live_number_idx`, absent from development.
  - `lib/db/src/schema/invoices.ts` and the invoice migrations were not modified
    by SN1. Do not change invoice indexes to force this Snow task through.
- Both managed API and CRM workflows started successfully. The transformed
  SnowEquipment Vite module returned HTTP 200; unauthenticated Snow API returns
  401 as expected.

### Signed-in browser verification

One browser pass, continued after the documented demo account was found missing.
Used a new isolated company and canonical disposable admin, never reset an
existing user's password. Verified:

1. Create company equipment with Plow truck; see it under Our equipment.
2. Change inline to ATV; open Equipment edit and see ATV.
3. Add rental, inspect vendor/rate/date and early-end warning.
4. Edit rate, reload, verify persisted value.
5. Switch to a second season, verify rental absent.
6. Follow every rail link with the URL season intact; no fixed planning name was
   requested as a storm ID.
7. Return, remove rental through confirmation, verify it disappears.
8. Confirm seasonal gear never appears in the company Equipment list.

Reviewed screenshots at 1440×1000: the shared rail/tables and rental edit dialog
match the existing CRM component language and approved mockup. No runtime or
Vite errors were observed. A few unattributed resource 404s on existing
Equipment pages were not traced. The standalone unauthenticated screenshot
capture timed out; authenticated browser screenshots supplied the visual check.
The tester verified zero remaining fixture assets, seasons, seasonal gear,
users, memberships, companies or associated sessions after cleanup.

Raw local evidence is under ignored `generated-artifacts/sn1-*` (typecheck
before/after, targeted tests, strict migration and schema-check output).

## Files changed

Database and ownership:

- `.migration-backup/migrations/0103_snow_shell_equipment.sql`
- `.migration-backup/migrations/0104_snow_season_unique_constraint.sql`
- `lib/db/src/schema/schema.ts`
- `artifacts/highplains-crm/src/shared/schema.ts`
- `docs/ownership/data-ownership-map.md`

API:

- `artifacts/api-server/src/lib/snowEquipmentValidation.ts`
- `artifacts/api-server/src/routes/snow.ts`
- `artifacts/api-server/src/routes/routes.ts`
- `artifacts/api-server/src/routes/snow.integration.test.ts`

CRM (all relative to `artifacts/highplains-crm/src/`):

- `App.tsx`
- `components/nav/WorkPageLayout.tsx`
- `components/snow/SnowRail.tsx`
- `components/snow/SnowSeasonPicker.tsx`
- `lib/snow.ts`
- `pages/SnowPlaceholder.tsx`
- `pages/SnowEquipment.tsx`
- `pages/SnowEventsList.tsx`
- `pages/NewSnowEvent.tsx`
- `pages/SnowEventDetail.tsx`
- `pages/EquipmentList.tsx`
- `pages/NewEquipment.tsx`
- `pages/EquipmentDetail.tsx`
- `pages/SnowSN1.rendered.test.tsx`
- `i18n/locales/en.ts`
- `i18n/locales/es.ts`

Handoff:

- `docs/scheduling/reports/SN1-shell-equipment.md`

SN2 is already queued; no overlapping follow-up work was proposed or implemented.

## Completion gate outcome

The configured completion review passed. The configured `schema-drift`
validation failed solely on the three invoice-index differences listed above;
required extensions, table/column drift and required SQL objects all passed.
That first attempt did not mark SN1 complete.

The user subsequently confirmed that these three differences belong to the
unmerged IC9 revision work in the shared development database and explicitly
authorized completing and merging SN1 with **only those three differences
excepted**, without changing the indexes.

The completion retry temporarily wraps validation with an exact comparison of
the three full catalog-difference strings above (including index definitions and
predicates). Required extensions, table/column drift, required SQL objects and
the complete disposable-catalog comparison still run. An unexpected difference,
changed index definition, missing prerequisite, execution error or any other
failure remains fatal. No checks are skipped, no invoice objects are changed,
and the normal validation command is restored after the attempt. This is a
task-local completion exception, not a permanent schema-check allowlist.
