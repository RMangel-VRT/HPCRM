# EQ1: Equipment foundation

Data, service math and the `/api/shop` setup API. No pages were added. Nothing
was published and nothing was written to Production.

## Changed files

- `.migration-backup/migrations/0135_equipment_foundation.sql`: additive, safe to re-run, no data statements.
- `lib/db/src/schema/schema.ts`, `artifacts/highplains-crm/src/shared/schema.ts`: new columns and five tables.
- `lib/db/src/equipmentService.ts`: pure meter, estimate, due-date and default-plan math.
- `artifacts/api-server/src/services/equipmentReadings.ts`: `recordReading()` and the `shop:<companyId>` lock.
- `artifacts/api-server/src/services/equipmentShop.ts`, `routes/shop.ts`, registered in `routes/routes.ts`.
- `docs/ownership/data-ownership-map.md`.
- Tests: `lib/equipmentService.test.ts`, `routes/shop.integration.test.ts`.

## Audit findings and choices

- The new `equipment` columns would have become writable through the existing
  equipment POST/PATCH (their schema is derived from the table). They are omitted
  from `insertEquipmentSchema`, so only `/api/shop` code can write them.
- The shared math keeps its own small calendar helpers because `lib/db` cannot
  import the API's `companyDay.ts`. "Today" is always passed in.
- Default plans are created on the first plan read (plans or schedule), and also
  before a first custom task is added, so it cannot suppress the defaults.
- Setting a baseline again replaces the earlier baseline for that unit and task.
  Otherwise an earlier, corrected date could never take effect. Job records stay.
- `PATCH /settings` is admin/office only, including the meter check interval,
  which the role table does not list. Office can view the meter check but not submit it.
- `confirmJump` applies to a whole meter check request.

## Verification

- New math and real-PostgreSQL route tests pass, including the worked example.
  `equipmentPatch.test.ts`, `snow.integration.test.ts` and
  `snowPlan.integration.test.ts` pass unchanged.
- `snowRoster.integration.test.ts`: one test exceeds the 5 s default timeout here
  and passes with a longer one. It was not timed on the old code.
- CRM equipment and Snow tests: 95 pass, 3 fail (`snowSB2`, `snowSB3`,
  `snowSB5` rendered). The same 3 fail with the previous CRM schema file.
- Typecheck matches the baseline: libraries clean, API 592 and CRM 207 existing errors.
- Schema drift and declaration parity pass on Development.
- The built API starts and the new routes answer 401 when signed out. Startup took
  longer than the workflow's 300 s limit here: existing per-company backfills run
  over about 440 companies, mostly test leftovers, in this Development database.

## Left open

- The legacy equipment form can still edit `current_mileage` / `current_hours`
  directly. Such edits create no reading and are replaced by the next reading.
  Existing values were not turned into readings. EQ5 reworks that form.
- A service record stores a meter value without its unit. After a unit's meter
  type is changed, set its "last done" again.
- No endpoint sends a reading correction yet; `recordReading()` enforces the
  admin and note rules for when one does.
