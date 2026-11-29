# IC8 — job and estimate draft invoices

## Result and safety boundary

Implemented behind the existing company `invoiceCenter` flag. No publishing,
production SQL, real-customer test edits, outbound email or external QuickBooks
write was performed. Development migration and disposable fixtures only.

**Owner-approved verification deferral (2026-11-29):** after being asked to
connect a disposable sandbox or waive that push, the owner replied,
“we will test in production.” The required real sandbox push is therefore
deferred to the owner's later production testing, not represented as passed.
No usable QuickBooks sandbox connection existed; test-created connection rows
contained fake credentials and were removed by their suites. This decision is
not authorization for the agent to publish, alter production data, push a real
invoice, or send email. All other implementation and local verification remains
as documented below.

## Actual merged predecessors

Inspected the merged IC1/IC2 editor/draft implementation (`4aef35bd`), IC3 durable
push/void/PDF implementation (`1cecf1f1`), IC5 Gmail delivery (`83ef4abf`), IC6
payment/drift reconciliation (`f4534c18`) and the current monthly contract billing
and source-claim implementation (`b1cd621f`).

The merged implementation already had frozen invoice discounts, the canonical
`mutateDraft` total writer, durable QBO claims, and immutable issued PDFs. These
were extended rather than replaced. Its source mirror handled ticket sources
only, not estimate-to-job resolution or the full IC8 lifecycle. Old campaign,
manual and repair creation routes still created Invoice tickets.

The actual estimate builder URL is
`/dashboard/estimates/builder/:estimateId`; no alternative route was introduced.
Expanded shared rules supersede the old category-only grouping for accepted
estimate drafts. Unsectioned invoices retain the previous output path.

## Migration proof

One new guarded numbered migration:
`.migration-backup/migrations/0102_invoice_job_drafts.sql`.

- Ticket-owned optional nonnegative quoted cents, quoting user FK with
  `ON DELETE SET NULL`, and quoting timestamp.
- Frozen invoice-line section label.
- No old columns, holders or migration filenames removed or renamed.
- Development run: **1 applied, 0 baselined, 116 already up-to-date**.
- Real-PostgreSQL test replays the migration and checks quote constraints and FK
  behavior in a disposable schema.
- Required extensions, schema drift, required SQL objects and disposable
  declaration parity checks passed.

Evidence: ignored local logs `generated-artifacts/ic8/migrate.log`,
`schema-final.log`, and the migration test in
`invoiceFeeders.integration.test.ts`.

## Caller inventory and behavior

| Caller/path | Flag on | Flag off / legacy |
| --- | --- | --- |
| Generic `PATCH /api/tickets/:id`, including web/mobile status requests | Same eligibility/status checks; post-commit idempotent job feeder; failure cannot undo status | Original RFB Invoice-ticket helper |
| Project/Estimate Request Invoicing-step fallback in the same PATCH | Post-commit draft attempt; also available in recovery | Original missed-gate fallback |
| Single campaign item `generate-ticket` | Creates the same billable Task and linkage; then attempts a PR draft | Original Task plus Invoice ticket |
| Campaign bulk `generate-tickets` | Uses that same shared generation helper | Original shared legacy helper |
| `POST /api/tickets/:id/create-invoice` | Uses idempotent job feeder | Existing legacy recovery, including no request body |
| `POST /api/tickets/create-invoice-from-project` | Uses idempotent job feeder | Existing manually titled Invoice ticket |
| `POST /api/admin/migrate-invoices` | Refuses new legacy holders with `USE_INVOICE_CENTER`; recovery is To invoice | Existing repair behavior |
| Direct single/batch creation of Invoice-type tickets | Refuses new legacy holders with `USE_INVOICE_CENTER` | Unchanged |
| Old snow-event Invoice-ticket generator | Refuses new legacy holders while enabled; directs to Invoice Center | Unchanged |
| Ticket type conversion | Existing identity-edit guard already rejects conversion into Invoice |
| Visit/mobile completion | Existing work-completed path, not a separate RFB Invoice-ticket creator |

No other RFB Invoice-ticket writer was found. Existing open Invoice tickets keep
their BillingView Mark invoiced actions. Inside Invoice Center, BillingView shows
those actual legacy tickets only; the separate missing-draft section owns new
job recovery, preventing duplicate/misleading legacy creation rows.

## Money, sources and lifecycle

- Live accepted version selection does not follow a newer draft revision.
- Exact extensions, section/line order, labels, quantities, units, rates,
  term/rate provenance, PO, memo and source metadata are carried.
- Frozen labor/total discounts become amount discounts with percent labels.
  Legacy null frozen totals fall back to frozen subtotals.
- Expected and actual totals are exposed as a blocking mismatch in editor and
  list readiness; acknowledgement is actor/note/amount-pair specific.
- Without accepted pricing: explicit quote (including zero), exact campaign
  estimated amount, or a genuinely unpriced source line. Notes are never parsed
  into prices. Additions are manual and preserve the source claim.
- Quote attribution is server-owned; Apply is explicit. Cosmetic source-line
  edits do not recompute an accepted extension.
- Sourced draft work location is read-only/live from the job; the existing
  durable issue claim captures it for issued documents.
- Ticket and estimate sources resolve to jobs for number/completion mirrors.
  Every live invoice must issue before closure. Shared scheduling checks apply;
  void releases work and recomputes remaining mirrors. Payment pulls delegate
  campaign invoiced/paid mirroring to the same owner.
- QBO and payment transactions take the scheduling company gate before their
  existing QBO/invoice locks to preserve shared lock order.

## Automated verification and baseline deltas

Full sequential invoice/legacy run: **473 passed, one new assertion failed**
across 474 tests. That assertion incorrectly expected currency symbols in PDF
table cells; the established table format omits them. It was corrected and both
PDF goldens then passed. Subsequent targeted runs passed:

- 126 checks covering ticket/quote/legacy creation and document output;
- the added historical Invoicing-fallback recovery branch;
- list/detail total mismatch and note-backed acknowledgement;
- the two final PDF output goldens.

There are 477 unique backend checks covered across the full run and those added
branches. Passing unchanged suites were not rerun solely to produce a single
aggregate green invocation.

Rendered client checks: initial Invoice Center **149 passed**, legacy billing
**36 passed**, ticket scheduling/visits **68 passed**. After the browser-discovered
refresh fixes, the affected source-card, legacy-list and ticket suites passed
**87 checks**, including two new regressions.
The final rail-count/net-amount correction passed **74 affected checks**,
including a regression asserting that an already-drafted source job is not
counted twice and that a $2,500 gross draft shows $2,250 after its frozen discount.

Original legacy route extraction fixtures had **69 failures / 57 passes** in an
isolated HEAD archive: predecessor transaction/customer-guard dependencies were
not injected. Only their harness dependencies were repaired; current assertions
pass with legacy production behavior unchanged. Original RFB helper assertions
remain intact.

Rebuilt isolated baseline versus delivered code: **API 585 → 585 existing
TypeScript diagnostics; client 183 → 183**, including the final display fixes.
These are zero-delta
comparisons, not claims that the repository-wide typechecks are clean.

Unsectioned, undiscounted document HTML is byte-identical to the isolated
predecessor output (SHA-256
`0b6c731051efaac1578a31fe5930a469b399818765dc3e143aa451cbf113a687`).
The sectioned document golden verifies order, totals and carried extensions.
The Chromium/stamping pipeline is unchanged; nondeterministic PDF metadata bytes
were not substituted for a content comparison.

Logs are retained under ignored `generated-artifacts/ic8/`; no archived duplicate
Drizzle configuration remains in the workspace.

## Browser evidence

Disposable signed-in estimate journey verified: normal login, UI acceptance
with 10% labor discount, actual Ready-to-invoice transition, one PR draft with
gross $2,500, frozen $250 labor discount and **$2,250 pre-tax**, exact source
extensions, section order, PO/memo, job-owned location, real ticket/estimate
invoice links and matching estimate difference. No Invoice-type ticket or
`invoice_for` link was created. `job_source_created` was verified in PostgreSQL;
there were no send/push attempts.

The first browser check found a duplicate legacy recovery display and a
post-commit chip refresh delay. The legacy list was narrowed inside Invoice
Center and ready jobs now refresh until a live draft appears. Regression checks
were added. A notice about a missing estimate-send status was attributable to
the artificial Task fixture, not changed estimate workflow behavior.

Sectioned draft evidence:
`generated-artifacts/ic8/invoice-draft-sectioned.png`.
The same browser verified the quoted juniper Task, changing its quote from
$1,850 to $1,950 without changing the draft until explicit Apply. Its chip
appeared after a real step-back/re-landing without reloading. Unquoted ash work
started with blank quantity/rate and an unpriced blocker; $275/$400 notes stayed
display-only. Pricing the source at $400 and adding a $25 manual fee produced
$425 with exactly one ticket source.

Additional evidence:
`invoice-juniper-quoted-editor.png`, `invoice-ash-unpriced-editor.png`, and
`invoicing-to-invoice.png` under `generated-artifacts/ic8/`. The last screenshot
predates the final rail-count/net-list correction; those corrections have
rendered regression coverage rather than another full browser pass.

The final disposable-company audit found **3 original jobs, 3 draft invoices,
0 Invoice-type tickets, 0 legacy invoice links, 0 email sends and 0 QBO pushes**.
The fixture company, customer, user, invoices and login session were deleted;
the private fixture-login file was removed. Cleanup evidence is
`generated-artifacts/ic8/browser-cleanup-proof.json`. No real-customer records
were used for the browser checks.

## Changed implementation areas

- Migration; DB ticket/invoice declarations; shared invoice DTOs and client
  ticket declarations.
- API `invoiceFeeders`, `invoiceJobSources`, `invoiceJobActions`, `invoices`,
  `invoiceReads`, `invoiceSourceSync`, `invoiceQbo`, `invoicePayments`,
  `invoicePdf`, document invoice renderer, RFB/completion helpers and invoice/
  ticket/campaign routes.
- CRM invoice source hooks, source-job and ticket/estimate cards, invoice
  details/lines/rail/editor, To invoice hub, legacy BillingView integration,
  ticket detail/edit, estimate builder, and English/Spanish messages.
- PostgreSQL/source lifecycle, trigger/campaign/legacy route, document golden
  and rendered UI regression tests; ownership map, API contract documentation
  and fixture-isolation guidance.
