# SN-EQ1 — Equipment saves and truck identifiers

## Scope and outcome

Implemented the supplied standalone SN-EQ1 brief without schema changes,
migrations, renaming existing units, production operations or publishing.
The existing equipment name remains the identifier; vehicle details are
read-only secondary presentation.

## Integration details

- Equipment PATCH now uses the partial insert schema with `safeParse`, omits
  client company ownership, and uses `pickProvided` to remove injected defaults.
  The schema already omits identity and timestamps. Invalid input returns 400
  with the validation message.
- Snow-role middleware, authentication/edit roles, retirement restrictions and
  the company photo ACL block remain. Sparse writes preserve omitted values.
  An empty parsed patch reads the current scoped equipment record and preserves
  not-found behavior instead of issuing an empty write.
- The four equipment dates are coerced to database-compatible Date objects.
  Detail labels and editor initialization retain the encoded calendar day,
  following the existing `dateOnly` convention rather than projecting midnight
  UTC into Denver. Date-picker selection still serializes local calendar
  components. The service-history instant formatter is unchanged.
- Edit/New Equipment have the requested English name/truck-ID label and helper,
  with Spanish equivalents; name validation is unchanged.
- One secondary-description formatter handles populated year/make/model and
  plate without dangling separators. Equipment list/detail, Snow owned equipment,
  Add to snow, team cards/pool/assignment choices and plan lanes use it.
- Snow owned-equipment and team reads now project the unit's own vehicle fields
  from company-scoped equipment. Team assignment IDs remain assignment IDs;
  there are no stored copies or schema changes.
- Rentals and subcontractor identities are untouched. Compact identity chips,
  equipment-ticket screens and existing names are unchanged.
- Inspected `components/snow/runSheetBits.tsx`: it has team/run summaries and
  warning text, not an owned-unit equipment list. No speculative equipment
  section or run-sheet data change was added.

## Changed files

- API: `routes/routes.ts`, `routes/snow.ts`, `services/snowTeams.ts`.
- Client: `lib/equipmentPresentation.ts`, `lib/snow.ts`, EquipmentDetail,
  EquipmentList, NewEquipment, SnowEquipment, SnowTeams and SnowPlan pages,
  and English/Spanish locale files.
- Tests: new `routes/equipmentPatch.test.ts`,
  `lib/equipmentPresentation.test.ts`, `pages/EquipmentIdentity.rendered.test.tsx`;
  expanded `pages/SnowPlan.rendered.test.tsx`.
- Updated the existing SN1 route-test harness to inject `pickProvided` and a
  scoped read dependency now required by the production PATCH registration.

## Verification

| Check | Result |
|---|---|
| `EQUIPMENT_DB_TEST=1 pnpm --filter @workspace/api-server exec vitest run src/routes/equipmentPatch.test.ts` | 12 passed |
| `TZ=America/Denver pnpm --filter @workspace/highplains-crm exec vitest run src/lib/equipmentPresentation.test.ts src/pages/EquipmentIdentity.rendered.test.tsx src/pages/SnowPlan.rendered.test.tsx` | 18 passed |
| Root `pnpm run typecheck`, baseline and delivered | Both exit 2, both 575 diagnostics; no added file/error-code counts |
| API build and managed workflow restart | Passed; server listening |
| CRM managed workflow restart | Passed |
| Changed Vite page modules | All six returned HTTP 200 through the preview proxy |
| CRM equipment route / unsigned equipment API | HTTP 200 / expected HTTP 401 |
| `git diff --check` | Passed |

The API tests execute the production route registration without unrelated startup
jobs. Coverage includes all four Date coercions, clear/retention, sparse snow-role
and photo updates on retired units, photo ACL arguments, invalid values, ignored
identity/company fields, no-op patches, auth/roles and missing/foreign records.

The opt-in database case executes the production storage method bodies against
transaction-local temporary equipment tables. It saves all four dates, applies
role/photo/no-op patches, reads the record again, clears the dates, and verifies
company isolation. It also exercises the real team read projection, checking
vehicle facts and assignment identity. The temporary tables disappear on
transaction completion; no persistent fixture or public table schema was changed.

Rendered tests exercise the actual date-picker trigger labels and detail form,
exact PATCH URL/body, mutation invalidation/refetch and remount, both locale
labels/required-name validation, list and Snow equipment identity, team cards
with an unchanged rental, and plan lanes. Presentation tests cover missing
vehicle fields, UTC-midnight dates, DST boundaries and leap day under Denver TZ.

The initial rendered fixture omitted Wouter's matching Route wrapper, yielding
an undefined route ID; the test fixture was corrected and now asserts the exact
PATCH URL. This was not a production save/refetch failure.

No end-to-end browser session or live photo upload was run: route/storage and
rendered checks cover the changed behavior without touching real equipment or
App Storage. The signed-out screenshot capture timed out during capture; it is
not visual evidence of the signed-in screens. Live transformed-module requests
and rendered tests are the verification evidence instead.

## Boundaries retained

No schema files, migrations, OpenAPI regeneration, data corrections, actual
equipment names, global timezone, ticket screens, production data or publishing
were changed. Existing unrelated root type failures remain; no clean-root claim
is made.
