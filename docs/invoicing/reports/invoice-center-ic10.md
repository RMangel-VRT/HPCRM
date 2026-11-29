# Invoice Center IC10 — separate accepted change-order invoices

## Delivered

- Detects replacement acceptance only when an earlier accepted version has
  issued estimate-line invoices. Reads frozen accepted total, falling back to
  frozen subtotal, and subtracts every effective draft/issued invoice's net
  pre-tax total once. No difference is stored on an estimate.
- Estimate Invoicing and To invoice offer explicit supplemental creation for
  positive differences, an eligible unpaid revision for negative differences,
  otherwise bookkeeper credit guidance. Zero differences render nothing.
- Supplemental drafts receive a new PR number, the required title, memo,
  accepted-version PO and source summary, and `supplements_invoice_id`.
  They never use the revision predecessor field.
- Line matching is exact section name + source line name + billed unit + billed
  unit price. Quantities aggregate across effective invoices and duplicate
  match keys, consume deterministically, and bill only new/added quantities.
  New lines retain frozen extended cents; quantity deltas use integer half-up
  extension. Added quantities receive the required suffix and new accepted
  source-line IDs.
- Only increased frozen discount deltas become amount discounts. Reductions,
  removals, discount shrinkage and caps are not silently balanced.
- Supplemental readiness compares both totals and blocks push until amounts
  match or an attributed nonblank note acknowledges those exact figures.
  Subsequent amount changes invalidate the acknowledgement.
- Each supplemental records its predecessor invoice families in invoice-owned
  provenance. Its comparison uses that cohort and its own accepted version;
  later supplementals cannot retroactively reduce the expected amount.
  Baseline revisions are counted once by their active composition.
- Both invoice directions link, including multiple originals and original
  revision families. An all-discount/empty supplemental retains event-owned
  source/job provenance while it awaits deliberate line entry.
- Existing source uniqueness plus company/operation/estimate serialization
  makes duplicate clicks and concurrent retries return the same draft without
  allocating another number. Cancelled attempts release the claim.
- The existing job-status writer reopens a job when a separate supplemental
  draft is created and waits for it to issue. No competing lifecycle writer.
- New UI wording, compact readiness labels and supplemental event labels are
  translated into English and Spanish. Requests capture the company header,
  use company/user keys, invalidate source/queue/detail caches and drop
  responses from an unmounted company view.

## Merged-predecessor interpretation

### Follow-up against fetched main

Fetched main from the project's origin and merged it into this branch. Main
already contained SN1 and merged IC9 and was an ancestor of IC10; the merge
therefore correctly reported already up to date. IC10's private in-memory
revision selector was removed. Accounting and idempotent recovery now consume
IC9's shared `currentInvoiceRow()` projection directly.

IC9's number indexes, status declarations, revision rows and migration 0105 are
unchanged from main. The only invoice-schema additions remain IC10's nullable
supplemental link and its FK. No Snow declarations were copied or edited.
Migration 0106 does not collide: main's highest migration is 0105, so no rename
is needed.

The added integration case exercises the merged revision creator, issued
predecessor plus draft number guard, source ownership, current-row projection,
and cancellation fallback. It compares IC10 accounting against IC9's invoice
list and proves that restoring the original composition updates the
supplemental's mismatch gate.

IC9 intentionally keeps an issued predecessor effective for job and campaign
mirrors while its revision is edited. That behavior is preserved. Commercial
change-order accounting instead counts the newest active composition of each
invoice number once, avoiding double-counting an issued predecessor and its
revision draft. Separately numbered supplements remain new obligations.

IC8's historical difference display uses billed-minus-accepted; it is retained
for that existing display. The new change-order DTO and every IC10 action use
accepted-minus-billed. The estimate panel consumes the server's effective
invoiced total rather than adding revision-history rows on the client.

Detection is computed on read after the existing acceptance lifecycle commits,
not by storing another estimate-owned figure or mutating an issued original.
The existing shared invoice-detail contract remains authoritative; the two new
endpoints are also registered in OpenAPI with regenerated helpers/validators.

## Migration proof and safety

Migration: `.migration-backup/migrations/0106_invoice_supplements.sql`.
Adds one nullable self-FK with `ON DELETE SET NULL`; rerunnable guards inspect
the relation's constraint name. No historical migrations were changed.

The socket-only PostgreSQL test launcher:

1. Starts a disposable local cluster with a clean environment.
2. Verifies database/user/socket/port identity before any writes.
3. Replays current declarations, preserving separately named duplicate UNIQUE
   constraints required by existing composite foreign keys.
4. Removes only the new supplemental column in the empty disposable database
   and applies the migration as a genuine pre-IC10 upgrade.
5. Runs service and HTTP tests with only the disposable connection.
6. Stops and removes the cluster on exit.

A real PostgreSQL migration test separately starts with an invoices table
without the new column, applies the migration twice, inserts an original and a
supplement, rejects an invalid FK, and proves nulling on original deletion.

Development read-back confirmed one migration ledger row and a nullable
`invoices.supplements_invoice_id` column. During installation, a redundant
invocation of the executable migration entry point raced an already committed
application and rolled back on its duplicate ledger entry; this is not counted
as a passing command. The read-back and disposable upgrade proofs are the
installation evidence.

No real customer fixtures were created for IC10. New backend tests use the
private local cluster; browser fixtures intercept API responses in memory.
No QuickBooks requests, customer emails, production writes or publishing were
performed by this task.

## Verification

Evidence is retained under ignored `generated-artifacts/ic10/`.

### Owner-authorized completion exception

The owner authorized completion with only the 93 known differences from the
unmerged SN2 schema excepted, with no changes to those objects and no other
exceptions. A one-off completion runner leaves the ordinary schema checker
unchanged and still requires the extension, schema/discovery and required-SQL
checks to pass strictly.

Only the exact previously observed SN2 report is accepted: five SN2 tables
(`snow_people`, `snow_teams`, `snow_team_members`, `snow_team_equipment`,
`subcontractors`), their specific catalog metadata, and their single dependent
subcontractor FK on seasonal equipment. It does not exempt that existing
equipment table or other Snow objects. The full 93 sorted catalog lines,
including definitions, have LF-normalized SHA-256
`eb3bb097fc384cdc3f10e64354bd3b444b85475175bc60638339ec5ad747ce5f`.
Object ownership, missing-only direction, exact count, complete digest and
successful execution are all checked. Added/changed invoice differences,
additional SN2 fields, other Snow differences, malformed output, and failed
prerequisites remain failures. No declarations or managed data are modified.

The runner is `scripts/src/check-ic10-schema.ts`; its eight unit checks are in
`scripts/src/check-ic10-schema.test.ts`. The normal registered validation command
is restored after this one-off completion attempt.

| Check | Isolated HEAD baseline | Delivered |
| --- | ---: | ---: |
| Focused backend suites | 98 passed | 129 passed |
| Rendered invoice client suites | 75 passed | 86 passed |
| API + CRM TypeScript diagnostics | 768 existing | 768 existing |
| Shared library declarations | Passed | Passed |

Normalized TypeScript diagnostic file/code/message sets are identical after
removing line/column coordinates. This is **zero new diagnostics**, not a claim
that the repository's typechecks pass.

After the main integration follow-up, all 129 backend and 86 client checks
passed again (`merged-main-api.log`, `merged-main-client.log`). The API
typecheck rerun reports the same 585 pre-existing diagnostics as the API
portion of the isolated baseline, with no normalized diagnostic differences
(`merged-main-api-types.log`). The client and shared declarations did not
change in this follow-up. The API was rebuilt/restarted and `/api/healthz`
returned 200. The web workflow was restored after removing its own stale Vite
listener and starts successfully.

Backend suites: invoice math, IC8 feeders, IC9 revisions, new change-order math
and new change-order integration tests. New cases cover exact matching fields,
duplicate keys, increased/unchanged/reduced/removed lines, both discount deltas,
legacy totals, multiple originals, serialized retries, number allocation,
two-way links, mismatch push rejection, note validation/invalidation,
deliberate adjustment, cancellation, source-job retention and closure,
stale-version/company/feature/access boundaries, and strict HTTP bodies.
Sequential three-version regressions cover two supplemental drafts in either
issuance order, prove both pass the real mismatch push gate without contacting
QuickBooks, and verify an earlier issued supplemental's revision remains valid
after a later supplemental exists.

Client suites: `InvoiceIC8.rendered.test.tsx` and
`InvoiceCenter.rendered.test.tsx`. Added coverage includes the estimate panel's
three cases, both queue amount directions and zero filtering, captured headers
and accepted-version request body, duplicate-click suppression, late company
response rejection, negative revision dispatch/permissions, bookkeeper
guidance, context links, and note-backed mismatch acknowledgement.

One controlled browser journey exercised the real To invoice and editor pages
with synthetic intercepted API fixtures. Verified positive creation and
navigation, original/estimate links, mismatch figures and note submission,
negative revision offer, credit guidance, billing-tag restrictions and zero
notice suppression. The estimate-side panel is covered by rendered tests,
not by the browser journey. No live QuickBooks acceptance is claimed.

Screenshots:

- `generated-artifacts/ic10/screenshots/01-queue-positive.png`
- `generated-artifacts/ic10/screenshots/02-queue-negative-revise.png`
- `generated-artifacts/ic10/screenshots/03-queue-negative-credit.png`
- `generated-artifacts/ic10/screenshots/04-queue-zero-no-notice.png`
- `generated-artifacts/ic10/screenshots/05-supplemental-context-draft.png`
- `generated-artifacts/ic10/screenshots/06-supplemental-mismatch.png`

The direct unauthenticated screenshot helper timed out on capture; the browser
journey captured the signed-in fixture pages with animations disabled. A
zero-only response originally left a section heading/link; the client now
filters zero rows defensively, with a rendered regression and refreshed capture.

Both managed Development workflows start and the API health endpoint returns
200. Code generation and `git diff --check` pass.

### Shared Development validation limitation

`check-required-extensions`, the missing-column part of `check-schema-drift`,
and `check-required-sql-objects` pass. The final
`check-declaration-parity` reports **93 unrelated differences** for Snow people,
teams, team members/equipment and subcontractors already present in shared
Development but absent from this fork. None concern invoice objects.
These objects were neither dropped nor copied into this task. Unexcepted shared
schema validation is therefore **not green**; the explicitly authorized
completion-only exception above does not claim otherwise.

## Changed files

Backend:

- `artifacts/api-server/src/services/invoiceChangeOrderMath.ts`
- `artifacts/api-server/src/services/invoiceChangeOrders.ts`
- `artifacts/api-server/src/services/invoiceSupplementReads.ts`
- `artifacts/api-server/src/services/invoiceJobSources.ts`
- `artifacts/api-server/src/services/invoiceReads.ts`
- `artifacts/api-server/src/services/invoiceSourceSync.ts`
- `artifacts/api-server/src/services/invoices.ts`
- `artifacts/api-server/src/routes/invoices.ts`
- `lib/db/src/schema/invoices.ts`
- `lib/db/src/invoiceContracts.ts`
- `.migration-backup/migrations/0106_invoice_supplements.sql`

Client:

- `artifacts/highplains-crm/src/components/invoices/InvoiceChangeOrders.tsx`
- `artifacts/highplains-crm/src/components/invoices/TicketInvoicing.tsx`
- `artifacts/highplains-crm/src/components/invoices/InvoiceSourceJob.tsx`
- `artifacts/highplains-crm/src/components/invoices/InvoiceSideRail.tsx`
- `artifacts/highplains-crm/src/pages/InvoiceEditor.tsx`
- `artifacts/highplains-crm/src/pages/InvoicingHub.tsx`
- `artifacts/highplains-crm/src/lib/invoiceSources.ts`
- `artifacts/highplains-crm/src/lib/invoices.ts`
- `artifacts/highplains-crm/src/i18n/locales/en.ts`
- `artifacts/highplains-crm/src/i18n/locales/es.ts`

Contracts, tests and handoff:

- `lib/api-spec/openapi.yaml`
- Regenerated `lib/api-client-react/src/generated/api.ts`, `api.schemas.ts`
- Regenerated `lib/api-zod/src/generated/api.ts`, `types/index.ts`, and seven
  new `types/invoiceChangeOrder*` / `types/invoiceSupplement*` schema modules
- `artifacts/api-server/src/services/invoiceChangeOrderMath.test.ts`
- `artifacts/api-server/src/services/invoiceChangeOrders.integration.test.ts`
- `artifacts/api-server/scripts/test-ic10-postgres.sh`
- `artifacts/highplains-crm/src/pages/InvoiceIC8.rendered.test.tsx`
- `docs/ownership/data-ownership-map.md`
- This report and relevant project-memory decision/compatibility notes
