# PC1: Progress records and the projects API

Server-only Project Center foundation. The governing documents are the PC1 slice file and the
Project Center rules file ("The numbers") attached to the task. **Nothing was published.**

## Migration

- **File:** `.migration-backup/migrations/0130_project_progress.sql` (0130 was the next unused number).
- **Tables:** `project_progress_updates` and `project_line_progress`. Both use named constraints and
  `IF NOT EXISTS` guards, following the `0125_invoice_photos.sql` pattern. They are declared with the same
  names in `lib/db/src/schema/estimates.ts`; the client schema copy is unchanged.
- **Constraints beyond the slice:** `project_progress_updates_invoice_source_check` (`source = 'invoice' OR
  invoice_id IS NULL`) enforces "invoice_id set only for invoice updates".
- **Development database:** the migration was applied with the migrate script. The schema-drift workflow
  check passes: schema in sync, required SQL objects present, declaration parity matches.
- **Ownership map:** a "Project complete to date" row was added to `docs/ownership/data-ownership-map.md`.

## DTO additions (`lib/db/src/invoiceContracts.ts`)

- `ProjectLedgerLineDto`: `completeToDate` and `valueCompleteCents`.
- `ProjectLedgerDto.progress`: a `ProjectProgressDto` with `workCompleteCents`, `needsBillingCents`,
  `billedAheadCents`, `step`, `nextVisit`, `lastUpdate` and `history` (newest first, at most 20).
- `PROJECT_STEPS` / `ProjectStep` and `PROJECT_PROGRESS_SOURCES` / `ProjectProgressSource`.
- `ProjectNextVisitDto` and `ProjectProgressHistoryEntryDto`.
- `recordProjectProgressInputSchema` / `RecordProjectProgressInput`: strict, with exactly one of
  `completeQuantity` (0 or more, at most 2 decimals) or `completePercent` (0–100) per line, and `note` of
  at most 500 characters.
- `projectListQuerySchema`: `customerId?` and `includeClosed?`, where `includeClosed` defaults to true.
- `ProjectListItemDto`, `ProjectCountsDto`, `ProjectListTotalsDto`, `ProjectListDto` and
  `ProjectRailCountsDto` (the counts plus `requests` and `estimates`).

## Endpoints

| Route | Access | Notes |
| --- | --- | --- |
| `POST /api/estimates/:id/progress` | admin/office (`estimateAccess`) + Invoice Center | `lockVisitCompany` → `invoiceOperationLock`. Unchanged lines are dropped, and nothing is written if nothing changed. Lowering is allowed. Returns the fresh ledger. |
| `POST /api/tickets/:id/progress` | same | Resolves the accepted estimate the same way `GET /api/tickets/:id/project-billing` does. |
| `GET /api/projects` | same | One repeatable-read, read-only transaction with one ledger per accepted, non-void estimate. |
| `GET /api/projects/counts` | same | List counts plus `requests` (board stage `new`) and `estimates` (`estimating · proposal · sent · decision`) from `loadEstimatesBoard`. |

Errors:

- 404 `NO_ACCEPTED_ESTIMATE`, plus 404 for another company's estimate or ticket.
- 400 `LINE_NOT_ON_ESTIMATE`.
- 400 `QUANTITY_OVER_LINE`.
- 400 `INVALID_REQUEST` for schema violations and duplicate lines.
- 404 `INVOICE_CENTER_DISABLED`.

Billing-tagged field users get 403.

## Ledger and billing behaviour

- **Mapping:** progress rows map forward with the ledger's own `resolveForwardLineId`. Rows that land on a
  removed line are skipped.
- **Complete to date:**
  1. the newest record, by `recorded_at` and then `id`;
  2. otherwise 1.0, if the estimate has no records at all and its ticket is at `work_completed`,
     `ready_for_billing` or a final status;
  3. otherwise the billed `doneToDate`.
- **First record on a finished job:** writing the first record ends rule 2, so that first record also
  carries every other line's current value (1.0) wherever it differs from billed done-to-date. Lines left
  unchanged therefore never drop silently. On open jobs nothing is carried.
- **History:** each entry's work complete uses the records up to that update. Lines with no record yet use
  billed done-to-date counting only invoice lines that existed at that update, so later bills never
  rewrite earlier entries.
- **Recording time:** records use `clock_timestamp()` taken after the locks, so recency follows lock order.
- **Step and next visit:** these follow the rules file. The next visit comes from one query on
  `visits.ticket_id`, joined to `crews`, using the Colorado company date.
- **Existing readers:** no existing field changed meaning. The PB1 tests (5), the PB3 PDF tests and the
  PB2 panel tests all pass unchanged; only their typed fixtures gained the new fields.
- **Billing records progress:** progress and remaining bills write one `source 'invoice'` update, in the
  same transaction, for lines whose billed done-to-date exceeds their current complete to date. Deposits
  never write an update.

## Tests

`artifacts/api-server/src/services/projectProgress.integration.test.ts` runs against the development
database: 12/12 tests pass. It covers:

- **Migration:** 0130 applied twice to a scratch schema, then each named check, the unique constraint and
  the `ON DELETE SET NULL` behaviour.
- **Fractions:** a quantity of 2.5 of 10 and a percent of 40 convert correctly, and a 1/3 fraction is
  rounded to 0.333333. Each of these is rejected with 400: a quantity over the line quantity, both fields,
  neither field, a percent over 100, 3 decimals, an empty list, a note over 500 characters, an unknown key
  and a line that isn't on the estimate. Unchanged lines write nothing.
- **Newest wins:** lowering a line to 30% after a 60% bill shows billed ahead of $300.00, and the draft is
  left untouched.
- **Change order:** v1 progress applies to the v2 line; the line removed in v2 drops out, and v1 line ids
  are refused.
- **Billing records progress:**
  - a bill to 60% on a line recorded at 40% writes one invoice update at 0.600000, linked to the draft;
  - a bill to 50% on a line recorded at 80% writes nothing for that line;
  - a discarded draft keeps its progress;
  - a deposit writes nothing.
- **EST-1042 figures ($260,000 net; discount shares checked by hand with largest-remainder rounding):**

  | State | Work complete | Needs billing | Billed ahead | Step |
  | --- | --- | --- | --- | --- |
  | Fresh project | 0 | 0 | 0 | ready_to_schedule |
  | After the 25% deposit ($64,999.97 billed) | 0 | 0 | 6,499,997 | ready_to_schedule |
  | Turf 100% and mainline 50% recorded | 4,209,598 | 0 | 2,290,399 | in_progress |
  | Flagstone 100% added | 9,984,991 | 3,484,994 | 0 | needs_billing |

  History entries carry the as-of work complete for each update.
- **No progressive billing:** a project at `work_completed` reads 100% complete, so its whole $260,000 is
  Needs Billing. Once the job draft exists, Needs Billing is 0. A final status also counts as finished; an
  open status does not. A first update of 20% / 100% on a finished job keeps the 100% line at 1.0, and a
  line left out also stays at 1.0. On an open job, unrecorded lines fall back to billed done-to-date.
- **History stability:** after recording line A at 40% and then billing line B to 100%, the history reads
  $900.00 for the invoice entry and still $400.00 for the earlier update.
- **Visits:** a planned visit on 2026-12-23 gives the step `scheduled`, the crew name and a `weekStart` of
  2026-12-21. Done visits and past planned visits don't count. A running visit is used when nothing is
  ahead. With no visit, the step is `ready_to_schedule`.
- **List:**
  - void and never-accepted estimates are excluded, and `customerId` filters the list;
  - items sort as work, then needs billing (higher first), then closed;
  - counts and totals cover only non-closed projects, and `includeClosed=false` hides closed ones;
  - the manager, `acceptedAt`, `lastInvoice`, the draft summary and the deposit `unpaid` → `paid` change
    are all checked.
- **Access:**
  - office and admin can POST, including through the ticket route;
  - billing-tagged and field users get 403 on all four routes;
  - another company gets 404;
  - a draft-only estimate or a ticket without an accepted estimate gets 404 `NO_ACCEPTED_ESTIMATE`;
  - the counts match the list and the board (2 requests, 2 estimates);
  - with Invoice Center off, the routes return 404.
- **Step rule:** a unit test covers the first-match order.

Regression runs:

- `projectBilling.integration.test.ts`: 5/5 pass.
- `documents/invoiceProgress.test.ts`: 9/9 pass.
- CRM `ProjectBilling.pb2.rendered.test.tsx`: 11/11 pass.
- The API server typecheck reports no errors in any changed file. The pre-existing baseline errors
  elsewhere are unchanged.

## Not done here

- No pages or menus (PC2–PC5).
- `listProjectsInProgress` is not retired (PC2 retires it).
- No change to how bills are calculated.
- **Nothing was published.**
