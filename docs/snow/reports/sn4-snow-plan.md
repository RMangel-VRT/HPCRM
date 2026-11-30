# SN4 — Snow plan, readiness and route ordering

**Rebased onto latest main (with Invoice Center IC12's `0110_invoice_line_catalog.sql`)
and renumbered to `0111_snow_plan.sql`. All configured validation now passes,
including full strict declaration parity.**

## Scope and predecessor

Implemented on the merged SN3 contract-depth implementation. Fetched `origin/main`
before implementation; this checkout already contained the newer SN3 work.
Existing SN1 rail/season/equipment and SN2 roster/locking behavior were inspected
and reused. The attached SN4 requirements and clickable Snow mockup governed this
implementation; no mockup customers, equipment or methods were backfilled.

No publication, production write, real-customer repair, standing-crew change,
campaign-team change, run sheet or mobile UI is included. Existing storm Generate
Tickets, Lock and Delete behavior remains unchanged.

## Migration and ownership

Allocated **0111_snow_plan.sql**, the next unused number after main's
`0110_invoice_line_catalog.sql` (originally 0110; renamed with `git mv`, content
unchanged). It was applied to Development with the ordinary strict migration
runner; its Development tracking row was renamed to match (same checksum), so the
runner neither re-applies nor reports drift. The integration suite also executes its guarded DDL twice.

Both schema declarations contain:

- `snow_site_settings`: property-owned priority, map-request calendar date and notes.
- `snow_plan_needs`: seasonal methods, assignments and separately reasoned overrides.
- `snow_team_stops`: company-scoped team/property membership and route order.

NULL-safe override pairing checks reject missing/blank reasons and missing depths.
Every owner has company scope and company-scoped customer/season references.
Requests validate team company, season and capabilities before mutation, under the
same company lock used by SN2 team changes/deletion/copying. Need IDs and route
positions survive ordinary property saves. Only `reconcileTeamStops` adds/removes
stop membership; exact-set reorder and copying change order, not membership.

The ownership map classifies future storm order as a **snapshot** and future impact
service/labor fields as the **automatic mirror** of `syncImpactsFromRunSheet()`.
Neither later-slice owner is implemented here.

## API

All six endpoints are registered through the existing Snow router and its existing
view/edit permissions and initiating-company header check:

| Method | Endpoint | Body |
|---|---|---|
| GET | `/api/snow/plan?season=` | — |
| PUT | `/api/snow/plan/needs/:customerId?season=` | `{ needs: [...] }` |
| PATCH | `/api/snow/plan/needs/:id/team` | `{ teamId }` |
| PUT | `/api/snow/teams/:id/stops` | `{ customerIds: [...] }` |
| PATCH | `/api/snow/sites/:customerId` | Supplied `priorityTag`, `mapRequestedOn`, `notes` only |
| POST | `/api/snow/plan/copy-from?season=&from=` | — |

The GET response contains `today`, `asOf`, `properties`, `teams` with ordered stops,
`readiness`, and `unassignedPeople`. The planning date is the later of the selected
season's start and Colorado today. Population comes from `snowCoveredCustomerIds`;
commercial scope and depths come from `customerContractProjector`, with its
own-before-parent rule and no parent/property scope merging.

Mutations return `{ ok: true }`. Invalid-method assignments and non-exact reorder
sets return 409 without applying their writes. Copy requires an empty target and
an earlier source season; only currently covered target properties copy. Teams
map by exact name, unmatched teams become unassigned, ambiguous mappings fail
explicitly, and mapped source route order is preserved. Overrides, reasons and
notes are copied as planning facts; site settings are not seasonal copies.

Team cards now read their actual count of planning stops rather than the SN2
zero placeholder. All five readiness totals and property coverage issues are
computed, not stored.

## UI and safety details

- By team and By property, six method filters, season selection, readiness filters,
  unassigned-needs queue and unassigned-person pool.
- Team lane people, methods, equipment state and existing SN2 warnings; ordered
  property cards, effective triggers, priority, scope notes and two issue summaries.
- Native chip assignment, whole-card assignment of all capable methods, same-lane
  reorder and server-message toasts on rejected drops. Exact reorder requests
  retain hidden/filtered stops. Lane DOM identity stays stable during drag hover.
- Property side panel with Needed, trigger, required override reason, capable team
  choices, scope notes, map request, priority and site notes.
- Per-user/company/season/property draft queues serialize whole-set autosaves
  across closing/reopening, retain invalid or failed drafts, and avoid overwriting
  edits with a background refetch. No optimistic assignment on a failed drag.
- Board assignment/reordering/copying pauses while panel edits are pending or
  unsaved, and until their refreshed projection arrives. Rejections revert only
  the revision they actually rejected, never a newer correction.
- Field managers retain view-only controls. Contract links use the existing
  term-specific helper and are hidden from readers who cannot open Contracts.
- English and Spanish strings added; roster/equipment mutations invalidate the
  planning projection.

### Existing-owner boundaries

“Mark received” leads to the existing property Maps manager until an actual active
snow map layer exists. Only then is the request clearable. No settings write can
pretend a snow map exists or bypass map/file permissions. This reconciles the
mockup action with the required real-map computation rather than adding a second
map-status owner.

The existing contract projector can represent independent simultaneous agreements.
The slice specifies a singular governing snow term but no precedence between two
simultaneous own snow agreements. Such ambiguity returns an explicit office-review
409 rather than inventing a commercial priority or combining scope. Resolving
such contracts, if encountered, is an owner decision.

## SELECT-only coverage gate

Ran the exact requested command against the configured **Development** database:

```sh
pnpm --filter @workspace/scripts exec tsx ../artifacts/api-server/scripts/compare-customer-snow.ts --all --counts-only
```

The script uses `SET TRANSACTION READ ONLY`; count-only output now excludes company
identifiers and includes the two directional counts. Aggregate results:

| Count | Result |
|---|---:|
| Previously enabled, without contract snow coverage | **0** |
| Contract snow coverage, not previously enabled | **0** |
| Total mismatches | **0** |
| Properties scanned | **12** |
| Active properties without any current term | **12** |

These are counts only, not a production-coverage assertion. No production
connection or production data was accessed for this comparison. Production
coverage/release and any customer repair remain the owner's decisions.

## Verification

### Final results after rebase onto latest main (0111)

| Check | Result |
|---|---|
| `check-required-extensions` | Passed |
| `check-schema-drift` (columns, required SQL objects, full declaration parity) | Passed — "Disposable declarations match the verified Development logical catalog." |
| Root `pnpm run typecheck`, latest main baseline (clean worktree) | Failed: **585** pre-existing diagnostics |
| Root `pnpm run typecheck`, with SN4 | Failed: **585** diagnostics; identical per-file/code set |
| New planning source diagnostics | **0** |
| SN4 API integration suite | **13 passed** |
| SN1/SN2 routes, SN3 depth and customer snow-write predecessor suites | **53 passed** (4 files) |
| Planning helpers, plan/drawer rendered tests and Snow SN1 rendered tests | **27 passed** (4 files) |

Main contained a temporary owner-authorized parity exception that skipped the
three undeclared SN4 tables and was written to fail once they were declared. It
is removed in this slice, so parity compares every object, including SN4's.
The earlier 15 invoice-line differences are resolved by IC12's merge; no
invoice objects were changed.

### Earlier history

Root diagnostics were compared after normalizing source line shifts. The only
message-text difference is the printed order of `name`/`companyId` in an existing
Zod error's inferred object type; the diagnostic and total are unchanged.
The root check stops at existing API-package failures, including existing CRM
schema/stub imports. A separate CRM check reported 183 diagnostics with none in
the new plan/drawer/helper files. No baseline checks were disabled or weakened.

Two initial integration runs hit Vitest's five-second per-case default on
multi-request network-database tests. The integration file now explicitly uses
a 30-second timeout. Final runs passed. The first declaration-parity run caught
an automatically named team FK; both declarations now name the migration's exact
constraint and the full check subsequently passed.

During completion, shared Development acquired seven invoice-line columns and
their related foreign keys/checks absent from this fork: detail, line type, unit
cost, and plant/hardscape/irrigation/quick-item catalog links. Together with a
changed rate-source check, the strict comparator now reports 15 differences.
None involve Snow tables. Do not remove those unrelated objects, import another
fork's incomplete billing design, or weaken the check. The owning invoice work
must merge before ordinary full parity can pass again. (Resolved: IC12 merged; see final results.)

Completion review also identified two autosave races. Both were fixed and gained
deferred-response rendered regressions: closing with multiple queued PUTs cannot
allow a board assignment until the saves and projection refresh finish; an older
409 cannot revert a newer corrected set that subsequently saves successfully.
The tests assert the final displayed checkboxes and persisted request payloads.
The correction was verified through rendered tests, not a second full browser pass.

A subsequent review identified the reverse direction: a completed board write
could permit a stale drawer/card write while its GET refresh was still pending.
Board mutations now await projection invalidation, and fetching/error states
continue to block new board writes and drawer opening until a successful GET.
Two actual rendered `SnowPlan` cases delay that GET, attempt stale card/drawer
actions, and prove that a later note save retains the new team assignment.
One case also rejects the GET and verifies the barrier survives until retry.

Regression coverage includes own/inherited term selection, selected planning
dates, all method/area mappings, override/contract/unstated triggers, stop
add/retain/remove, invalid 409 rollbacks, exact-set reordering, empty-only mapped
copy and competing copies, concurrent saves, settings omission/normalization,
real active-map status, capability changes, all readiness issues, cross-company
and role restrictions, team deletion, and actual database rejection of invalid
NULL override pairs. Drawer tests cover serial saves, missing reasons, errors,
close/reopen races, retained failed drafts and real-owner links.

Both managed web/API workflows were restarted and came up successfully.

### Signed-in browser pass

One desktop pass at 1500×1000 used an isolated synthetic company, canonical
synthetic admin, three properties, signed scoped terms, a dated season and two
teams. It passed:

- Saving Hand/Plow needs, method-restricted team selects and scope notes.
- Blocking an override with no reason without sending a request; saving the
  override once its reason was entered.
- Closing, reopening and reloading without losing needs, team choices or notes.
- Rapidly enabling three methods and immediately closing/reopening without
  dropping a method.
- Invalid-method chip drop returning 409 with server-message toast and no move.
- Valid chip assignment, readiness refresh, two-card route reorder and persisted
  order after reload.
- Map-request date and priority persistence; received-map link preserves real
  map ownership.
- Property view/readiness/service controls and actual team-card property counts.

Inspected populated board screenshot `kfw3f2` and saved drawer `by1adc`.
Additional evidence: missing reason `5vnz2h`, requested map `ceravz`, rejected drop
`tc59in`, valid drop `m75y2z`, persisted reorder `yhpmcm`.

The browser did not separately exercise whole-card cross-team drops (the payload
logic is covered by Vitest), click the received-map link, or test simultaneous
edits from multiple browser sessions. It observed expected pre-login 401s and the
intentional 409, plus one dashboard 401 unrelated to Snow. The synthetic company,
user and session were removed; a company/user-scoped residue scan reported zero
remaining fixture rows. No external sends/uploads occurred.

A separate unsigned screenshot capture timed out; the successful signed-in
screenshots above supplied the visual evidence instead. No further full browser
pass was run.

## Changed files

### Schema and shared contracts
- `.migration-backup/migrations/0111_snow_plan.sql`
- `scripts/src/check-declaration-parity.ts` (removed main's temporary SN4 exception, as it instructs on merge)
- `lib/db/src/schema/schema.ts`
- `lib/db/src/snowPlanContracts.ts`
- `artifacts/highplains-crm/src/shared/schema.ts`
- `docs/ownership/data-ownership-map.md`

### API
- `artifacts/api-server/src/routes/snow.ts`
- `artifacts/api-server/src/routes/snowPlan.ts`
- `artifacts/api-server/src/routes/snowPlan.integration.test.ts`
- `artifacts/api-server/src/services/snowTeams.ts`
- `artifacts/api-server/src/services/snowPlan.ts`
- `artifacts/api-server/src/services/snowPlanRead.ts`
- `artifacts/api-server/scripts/compare-customer-snow.ts`

### CRM
- `artifacts/highplains-crm/src/App.tsx`
- `artifacts/highplains-crm/src/pages/SnowPlan.tsx`
- `artifacts/highplains-crm/src/pages/SnowPlan.rendered.test.tsx`
- `artifacts/highplains-crm/src/components/snow/PlanDrawer.tsx`
- `artifacts/highplains-crm/src/components/snow/PlanDrawer.rendered.test.tsx`
- `artifacts/highplains-crm/src/lib/snow.ts`
- `artifacts/highplains-crm/src/lib/snowPlan.ts`
- `artifacts/highplains-crm/src/lib/snowPlan.test.ts`
- `artifacts/highplains-crm/src/i18n/locales/en.ts`
- `artifacts/highplains-crm/src/i18n/locales/es.ts`

### Handoff
- This report.
