# SN2 — Subcontractors, snow people and seasonal teams

## Integration and approved leader rule

Implemented against the merged SN1 checkout and inspected its actual routes,
schemas, UI, migration files and handoff. Read the approved clickable HTML
directly. No mockup people, teams or subcontractors were imported.

The user resolved the brief's conflict between moving any selected person and
retaining a leader on every crew: require a replacement leader in the same
atomic save. The dialog asks for one replacement for each affected crew. The API
validates replacement identities and the complete final assignment graph before
writing, then transfers memberships and updates old crew leaders together.
Missing replacements return 409 with no partial changes; invalid or duplicate
references return 422. No automatic leader selection or leaderless crew is used.

No standing crews, campaign teams, customer snow coverage, storm ticket
generation, locking/deletion, billing, mobile screens or production data were
changed. Nothing was published.

## Data and migration

Allocated **0108_snow_people_teams.sql**, the next unused number after the newly
merged Invoice Center migrations 0105, 0106 and 0107. The task initially used 0105
before those concurrent changes merged; only this task's still-unmerged new file
was reallocated. No pre-existing main-branch migration was renamed.
The guarded additive migration creates:

- `subcontractors`, including contact details, free service labels, optional app
  user, insurance date/private path, active state, notes and timestamps.
- `snow_people`, a reusable company roster with optional unique company/user
  linkage, phone, validated roles, active state and timestamps.
- `snow_teams`, including company/season, identity/color/order, kind, leader or
  subcontractor and methods.
- Company-scoped `snow_team_members` and `snow_team_equipment`.
- The deferred company-scoped seasonal-equipment/subcontractor foreign key.

Both handwritten schema declarations and the ownership map were updated.
Kind pairing and exactly-one-equipment checks explicitly reject invalid NULL
combinations. Composite references protect company-owned season, leader,
subcontractor and membership relationships. All other linked IDs are validated
within the active company and applicable season before writes.

Roster/team writes lock the company row, so simultaneous moves and copy-forward
serialize. Saves replace complete submitted lists and move selected assignments
from other teams in that season in the same transaction. Omitted PATCH fields
retain their values; request schemas do not inject defaults.

Copy-forward chooses the most recent earlier dated season with teams, copies
team identities/settings, members and owned-equipment links, and excludes all
season equipment. It rejects a nonempty target season. Snow-plan property counts
remain zero until SN4. Future storm order is documented as a snapshot; future
impact fields as a named automatic mirror, not additional owners.

The migration was executed twice against development by the regression suite to
verify replay safety. Existing migration filenames were not changed.

## API

SN2 endpoints are registered through the existing Snow route registration.
Snow view/edit permissions and the existing account-manager role projection are
preserved. Subcontractor directory/file access requires admin/office. Snow
field managers receive only the minimal subcontractor projection on team cards,
never the real insurance object path or directory access.

| Method | Path | Purpose |
|---|---|---|
| GET / POST | `/api/subcontractors` | Company directory / create |
| GET / PATCH / DELETE | `/api/subcontractors/:id` | Scoped read, partial update, delete |
| POST | `/api/subcontractors/:id/insurance/upload-url` | Private, identity-bound pending upload |
| POST | `/api/subcontractors/:id/insurance` | Validate bytes and accept immutable certificate |
| GET | `/api/subcontractors/:id/insurance` | Authorized private certificate bytes |
| GET / POST | `/api/snow/people` | Roster with optional `?season=` team projection / create |
| PATCH / DELETE | `/api/snow/people/:id` | Scoped partial update / delete |
| GET / POST | `/api/snow/teams?season=<id>` | Seasonal projected cards / transactional save |
| PATCH / DELETE | `/api/snow/teams/:id?season=<id>` | Transactional partial update / removal |
| POST | `/api/snow/teams/copy-forward?season=<id>` | Copy earlier teams into an empty season |

Existing seasonal-equipment endpoints now accept validated subcontractor links.
Their writes participate in the same company lock. No generic Equipment access
was broadened.

Team POST/PATCH accepts optional `leaderReplacements: [{ teamId, personId }]`
alongside the complete membership/equipment lists. This is a transient command,
not another stored owner. Replacement leaders cannot also join the target or
lead multiple affected crews; cross-company/season team references are rejected.

Insurance reuses the private company-document storage mechanism. Grants are
bound to company, subcontractor, user and session, expire, and target fresh
pending object paths. Acceptance validates declared metadata and actual PDF/JPEG/
PNG bytes, copies to a new immutable accepted path, and checks the certificate
identity under lock to prevent stale replacement/replay. Accepted paths are
never signed for PUT. Reads stay authenticated, company-scoped, private/no-store,
sandboxed and nosniff; the generic object route still refuses company documents.

The OpenAPI contract and generated React client/Zod models include the endpoints.
The current Snow UI retains the established company-captured request helpers.

## UI

- Settings → Company → Subcontractors is a standalone Settings-rail page after
  Crews, registered before the generic settings route. It includes all directory
  fields, preset/custom handles, private certificate upload/view, active state,
  equipment/team usage and all four insurance states.
- Snow People includes role stats, optional user links, phone/roles/active edits,
  selected-season team projections and deletion.
- Snow Teams includes cards, leader outlining, method chips, live warnings,
  crew/subcontractor dialogs, equipment assignment, inline rental/subcontractor
  gear creation with automatic selection, unassigned pools and copy-forward.
- Both Snow Equipment tables and People show navigable team projections. The
  seasonal equipment dialog now enables subcontractors.
- Owned-equipment edits invalidate projected team cards as well, so changed
  equipment roles/statuses refresh the live warnings on the next view.
- English and Spanish strings accompany the new controls and states.

## Verification

- API Vitest: **22 passed** in the SN1 and SN2 suites; **16** are new SN2 cases.
  Coverage includes people/owned/seasonal assignment uniqueness, different
  seasons, concurrent moves, atomic rollback, all linked-ID company/season
  boundaries, optional and unique user links, PATCH omission/empty normalization,
  real PostgreSQL NULL-safe checks, every warning, live equipment/COI changes,
  most-recent copy-forward and exclusions, subcontractor references, role gates
  and secure insurance acceptance/read restrictions. Additional real-database
  cases cover same-save leader transfers on POST/PATCH, invalid replacements,
  rollback, assigning an unassigned replacement and chained transfers.
- CRM Vitest: **19 passed** across the Snow rendered/helper suites, including
  displaced-leader detection, replacement-candidate exclusions and stale-pick
  filtering.
- OpenAPI code generation and `pnpm run typecheck:libs`: **passed**.
- Root `pnpm run typecheck`: **585 before → 585 after**, exit 2 both times.
  Root recursion stops after the existing API errors. No additional Snow
  diagnostic was introduced. Before/after logs are retained.
- Separate CRM typecheck: **183 existing errors**, matching the SN1 handoff.
  This includes pre-existing App effect-return errors, frontend schema-stub
  typing errors, and the ScopeEditor test missing snow-trigger props.
- Development column/table drift and required SQL objects: **passed**.
- Full `pnpm --filter @workspace/scripts run check-schema-drift`: failed only
  on the same **three unrelated invoice-index differences** documented in SN1:
  development has `invoices_draft_number_idx` and `invoices_issued_number_idx`;
  this checkout instead declares `invoices_live_number_idx`. Invoice indexes
  and invoice declarations were not altered. The user explicitly approved
  a separate task-local exception for those exact three definitions/predicates
  for SN2. The exception still runs required extensions, column/table drift,
  required SQL objects and the entire disposable-catalog comparison. Any other
  difference or execution failure remains fatal. Normal validation is restored
  after the completion attempt; no permanent allowlist is shipped.
- API and CRM workflows started successfully; unauthenticated Snow/directory
  file probes returned 401. `git diff --check` passed.

One signed-in browser pass used a synthetic company, admin, season and roster.
It created Alpha with a leader/member and inline rental, confirmed the rental
was selected and the early-return warning persisted, then moved the regular
member and rental to Beta. Reload and database inspection confirmed exactly one
assignment each; Alpha kept its leader and displayed the newly missing plow
warning. People and Equipment projected Beta, and the standalone Subcontractors
dialog opened and closed correctly. No page errors occurred. One initial save
was interrupted by a development-server reload; no team or duplicate rental was
created. All fixture company, user, season and snow rows were removed afterwards.
One focused follow-up to that same browser tester verified only the newly
approved leader rule: editing Beta to take Alpha's leader displayed a replacement
select, saving without a pick made no mutation and kept both crews unchanged,
and selecting Alpha's remaining member sent exactly one PATCH with the
replacement command and whole lists. Reload and database inspection confirmed
the old crew's new leader, the transferred member, no duplicate assignments and
every leader still belonging to their crew. Both fixture sessions and all
synthetic rows were removed. No additional full browser pass was run.

Authenticated screenshots were reviewed for the populated team board and
Subcontractors dialog. The separate unauthenticated screenshot tool timed out;
the signed-in screenshots supplied the visual check.

Raw verification output is under ignored `generated-artifacts/sn2/`.

## Changed files

Database/ownership:

- `.replit` (restored normal schema validation after task-local exceptions)
- `.migration-backup/migrations/0108_snow_people_teams.sql`
- `lib/db/src/schema/schema.ts`
- `lib/db/src/snowRosterContracts.ts`
- `artifacts/highplains-crm/src/shared/schema.ts`
- `docs/ownership/data-ownership-map.md`

API:

- `artifacts/api-server/src/routes/snow.ts`
- `artifacts/api-server/src/routes/snowRoster.ts`
- `artifacts/api-server/src/services/snowTeams.ts`
- `artifacts/api-server/src/lib/snowEquipmentValidation.ts`
- `artifacts/api-server/src/routes/snow.integration.test.ts`
- `artifacts/api-server/src/routes/snowRoster.integration.test.ts`

CRM, relative to `artifacts/highplains-crm/src/`:

- `App.tsx`
- `components/nav/settingsNav.ts`
- `components/snow/SeasonEquipmentFields.tsx`
- `components/snow/teamBits.tsx`
- `pages/SubcontractorsPage.tsx`
- `pages/SnowPeople.tsx`
- `pages/SnowTeams.tsx`
- `pages/SnowEquipment.tsx`
- `lib/snow.ts`
- `lib/snowSN2.test.ts`
- `pages/SnowSN1.rendered.test.tsx`
- `i18n/locales/en.ts`
- `i18n/locales/es.ts`

API contracts:

- `lib/api-spec/openapi.yaml`
- `lib/api-client-react/src/generated/api.ts`
- `lib/api-client-react/src/generated/api.schemas.ts`
- `lib/api-zod/src/generated/api.ts`
- `lib/api-zod/src/generated/types/index.ts` and generated SN2 model/query files
- `lib/api-zod/src/index.ts` (explicitly disambiguates generated path/query names)

Handoff: this report and the approved leader rule in
`.agents/memory/snow-handler-direction.md`. No overlapping SN3–SN5 work was
implemented.

## Additional shared-database validation drift

After approval of the exact three-index exception, another Invoice Center slice
added two more objects to the shared development database:

- Column `invoices.supplements_invoice_id`:
  `["character varying",false,null,"","",null]`.
- Constraint `invoices.invoices_supplements_invoice_id_fkey`:
  `["FOREIGN KEY (supplements_invoice_id) REFERENCES invoices(id) ON DELETE SET NULL",true,false,false]`.

The temporary exact exception initially rejected these additions. The user
subsequently explicitly approved both exact definitions as well. The completion
attempt therefore permits only these two objects plus the three previously
approved index definitions, with all other differences remaining fatal.
No invoice schema or data was changed by this task.

## Verification after syncing the latest main project

The completion attempt first needed to sync the newly merged Invoice Center
work. Resolved the shared OpenAPI additions by retaining both Invoice Center
and Snow paths/models, then regenerated the clients rather than hand-merging
generated files. The pending Snow migration was **0107** at that point, following
the merged Invoice Center migrations 0105 and 0106. It was subsequently
reallocated to **0108** after the statements migration merged as 0107.

After that sync:

- API Vitest: **21 passed**; CRM Vitest: **18 passed**.
- Code generation/library typecheck passed.
- Root typecheck remained **585 errors**, unchanged from the initial baseline.
- The five specifically approved Invoice Center differences are now resolved by
  the merged declarations; those exceptions are no longer needed.
- Restored the normal `schema-drift` command. No temporary Snow exception is
  registered or shipped.
- Strict catalog comparison now reports **54 different entries** from the
  not-yet-merged monthly-statements work: the `statements` and `statement_items`
  tables and their columns/constraints/indexes, `customers.send_monthly_statement`,
  and the prerequisite `(company_id, id)` unique constraints/indexes on customers
  and invoices. The Snow column/table and required-SQL checks still pass.

The owner subsequently approved a one-attempt exception for exactly those 54
entries, with all prerequisites and the complete catalog comparison retained.
Any changed or additional entry remains fatal. Their exact
sorted report has SHA-256
`45b6aa869f50d399d35f3cf9a983dbb2b3d6f26328146ab672e8050f1ab978de`
and is retained in
`generated-artifacts/sn2/schema-drift-after-rebase.log`.
The temporary gate compares that exact fingerprint and permits no overrides.
Ordinary strict validation is restored in the final project configuration;
the temporary gate is not shipped. No statement schema/data is changed.

The completion retry's code review passed. Its configured `schema-drift`
validation initially failed solely on those same 54 entries, with the identical
report hash above; required extensions, table/column drift and required SQL
objects passed. The owner-authorized completion retry uses only the bounded
exception described above.

### Final configuration correction

The exact 54-entry comparison itself passed, but the completion attempt rejected
the temporary registration of an ignored validation script. Cleanup while that
attempt was running did not satisfy the final-configuration requirement.
Restored the ordinary strict `schema-drift` command before the next attempt;
no ignored script is referenced by the final configuration.

Also fixed the review's equipment-edit edge case: existing assets remain
removable when their equipment-owned snow role is cleared. Unrelated non-snow
assets are not offered for assignment. Client choice filtering and a
real-database removal regression both pass. Final focused results are
**22 API + 19 CRM = 41 passing tests**, with root typecheck still **585**,
unchanged from the original baseline. No further full browser pass was run
for that small, directly covered fix.

The owner-approved exception has not been broadened. If the strict check still
finds the statements differences, the remaining clean resolution is to merge
the statements work and retry normal validation.

### Statements merge and final normal validation

The monthly-statements task subsequently merged. Synced its schema and API
changes, retained all its frontend contract exports, and removed duplicate
exports introduced by the merge. Reallocated only this pending Snow migration
to **0108**, after the existing **0107_statements.sql**. Normal strict validation
is registered; none of the prior one-off exceptions are active.

Post-merge verification: **22 API tests and 19 CRM tests passed**; regeneration
and the library typecheck passed. Root typecheck remains **585 errors** and the
separately checked CRM remains **183 errors**, matching both original baselines,
with no Snow diagnostics. The final completion attempt runs ordinary strict
schema validation and code review against this integrated state.
