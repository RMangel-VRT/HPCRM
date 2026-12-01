# Invoice Center IC15 — fuel surcharge and invoice screens

## Scope and ownership

Implemented the supplied brief on the merged IC12–IC14 / CI2 code. The expanded
shared rules available in this checkout stop at decision 13; the supplied IC15
attachment governs the surcharge decision. No replacement rules or specification
pack was created. Historical migrations were not renamed.

The owner-approved typecheck criterion is **no new diagnostics against a fresh
baseline**, not unrelated root typecheck repair.

- Fuel is an optional invoice-owned setting, available on editable PR, MA and SN
  drafts. Add suggests 2.99% and the customer label “Fuel surcharge”; staff can
  change the percent, dollars and label or remove it. Nothing applies it
  automatically, including monthly runs. Estimates have no surcharge.
- `mutateDraft` remains the sole computed-money writer; `setInvoiceStatus`
  remains the status/source-live writer. Revision creation intentionally copies
  the settings and computed amount with the rest of the invoice snapshot.
- BigInt half-up percent calculation runs after labor and total discounts.
  Fixed dollar fuel is not capped at the goods amount. Existing signed-integer
  storage limits fail explicitly rather than silently truncating.
- Full pre-tax payable amounts include fuel in lists, monthly projections,
  revisions, QBO reconciliation, PDFs and emails. The shared
  `invoiceGoodsTotalCents` projection excludes it from accepted-estimate
  readiness, list SQL/acknowledgements, job/source totals, change-order cohorts
  and the client fallback sum. Revision diffs deliberately keep full amounts.
- QBO receives one Fees & Surcharges sales line, Qty 1 / UnitPrice = surcharge,
  after discounts. Positive fuel requires that item linkage before push.
  Total discounts remain fixed-amount QBO discount lines, even when the CRM
  setting is percent, so a later fee cannot change their base.
- PDF/email positive rows follow discounts. Zero/absent fuel inserts no markup.
  Existing issued PDF retrieval, durable remote-write recovery, payment/tax
  ownership and send snapshots were not changed.

## Six screen corrections

1. Issued Revise dismissal uses “Not now” / “Ahora no”; draft cancellation keeps
   its original wording.
2. Shared section counts use singular/plural translations. Revision summaries
   join three plural-aware parts, including
   `1 line added · 2 removed · 1 changed`.
3. Loaded status selects Drafts for draft/cancelled, Paid for issued-and-paid,
   otherwise In QuickBooks; loading starts on Drafts.
4. Sidebar and rail share one company/user-scoped hook: drafts + non-stranded
   waiting holders + waiting jobs. Sidebar polling remains 60 seconds, including
   all three inputs. Flag-off legacy counts and existing role/tag gates remain.
5. The title owns available width; action buttons wrap. Its autosizing textarea
   displays the full title at desktop and narrow widths, preserving Enter-to-blur
   rather than introducing title newlines.
6. Job location displays the middot before the description only when a label
   exists; label-only and description-only cases omit the separator.

## Migration and read-only schema evidence

`0114_invoice_fuel_surcharge.sql` was unused at preflight and adds only:

| Object | Definition |
| --- | --- |
| `fuel_surcharge_kind` | nullable text |
| `fuel_surcharge_value` | nullable integer; basis points or cents |
| `fuel_surcharge_label` | nullable text |
| `fuel_surcharge_cents` | integer NOT NULL DEFAULT 0 |
| `invoices_fuel_surcharge_check` | all-null disabled settings, or explicit non-null valid kind/value; percent 1–10000, dollars at least one cent |
| `invoices_fuel_surcharge_amount_check` | computed amount nonnegative |

The real PostgreSQL proof builds invoice tables from migration 0060 in an
isolated transaction/schema with minimal FK dependencies, applies 0114 twice,
checks valid boundary values and rejects invalid kind/value, orphan label,
both NULL-mismatched pairs, zero/negative settings and negative computed money.
It rolls back the entire proof schema. Application tests use disposable
Development companies and mocked external transports only.

Read-only Development/Production catalog inspection of Publish-supported invoice
columns and CHECKs found **exactly four added columns and two added checks**,
zero removals and zero changed existing definitions. Evidence:
`generated-artifacts/ic15/{development,production}-invoice-catalog.json` and
`invoice-catalog-diff.txt`. Source schema diff is limited to those same objects.
Required extensions, required SQL objects, schema drift and logical declaration
parity against a disposable PostgreSQL database all passed.

The platform's publish-plan inspection callback was unavailable in this session;
the evidence above is an actual read-only catalog comparison, not a claim that
the interactive Publish dialog was opened or that a production migration ran.
No production rows were queried or written.

## Verification

Full logs and screenshots are ignored under `generated-artifacts/ic15/`.

| Check | Result |
| --- | --- |
| Fresh root `pnpm run typecheck` baseline | 576 existing diagnostics |
| Final root `pnpm run typecheck` | 576; normalized full-message multiset unchanged, zero added or removed |
| Pre-edit invoice document/email fixtures | 2 files, 23 passed |
| Focused surcharge / source / supplemental database batch | 39 passed; 3 existing long-fixture tests hit their 20-second suite limit |
| Broad invoice/document/email/monthly/estimate-math run | 21 files; 349 passed, only 3 long-fixture timeouts |
| Final long-fixture + positive QBO transport rerun | 2 files; all 4 selected tests passed; other 36 deliberately filtered because already exercised |
| Final bilingual IC12/counts/shared estimate-discount rendering | 3 files, 60 passed |
| Billing access/navigation + IC12 rendering | 3 files, 76 passed (overlaps IC12 above) |
| Additional invoice/estimate preview regression files | 5 files, 118 passed |
| Estimate base/discount math | 2 files, 44 passed (base math overlaps broad run) |
| Schema extension/drift/required-object/declaration parity checks | Passed |
| Restarted API and CRM workflows | Serving; `/api/healthz` returned `{"status":"ok"}`, frontend HTTP 200 |
| Whitespace/conflict check | `git diff --check` passed |

Typecheck logs are `typecheck-baseline.log`, `typecheck-final.log` and
`typecheck-comparison.json`; both root commands exit 2 on the same existing
diagnostics. A temporary new test-fixture duplicate-property diagnostic was
fixed before the final comparison; no unrelated diagnostics were repaired.

An additional CRM-only typecheck was run because the root recursion stops on
the existing API failure. It exposed a missing company/user context in a new
read-only rendered test; that fixture was corrected and its six bilingual
location cases rerun. The CRM-only check still reports 183 diagnostics in
unchanged files; it is **not** claimed as a clean frontend typecheck. No new
production-file diagnostic was found. See `crm-typecheck.log`.

The three timeouts were pre-existing multi-generation change-order fixture
tests, not failed assertions. Their file-level 20-second allowance overrode the
command's longer default. The relevant suite now allows 60 seconds per test.
All three passed with that allowance, together with the added positive-surcharge
QBO push test. Thus every assertion in the broad run was verified successfully;
the initial nonzero broad-run exit and filtered rerun are retained transparently
in `api-regressions.log` and `api-final-targeted.log`. The new transport test
additionally proves missing fuel linkage causes **zero remote requests**, then
issues the discounted surcharge invoice, reconciles full pre-tax plus QBO tax,
and reuses its issued PDF.

Coverage includes percent/flat settings, both discount orderings, half-cent
rounding, no flat business cap, storage overflow, removal, all three prefixes,
issued-edit rejection, revision copies/full diffs, accepted-estimate detail/list
SQL and acknowledgements, ticket/estimate source totals, supplemental cohorts,
QBO linkage/body/reconciliation, monthly amounts, positive document/email rows,
and zero/absent output equivalence. Predecessor deterministic invoice HTML hashes
and email snapshots are retained unchanged, proving the no-surcharge rendering
input/output path remains byte-identical. Historical issued PDFs are reused,
not regenerated.

### Browser evidence and limitations

One browser journey used the real CRM UI with **all `/api/**` requests intercepted
by Playwright** and an in-memory synthetic admin/company/invoice. No login
credentials, live records, API workers, Gmail or QuickBooks were used. Server
persistence and remote recovery are verified separately by real-DB/mocked-
transport integration tests, not asserted from this browser mock.

- 1280×900: full 60-character title on one line; title box 709px; document
  scroll/client widths both 1280, title scroll/client widths both 707.
- 390×844: title wraps to two lines; document widths both 390, title widths both
  325; action buttons wrap without overlap.
- Add prefill, positive amount, discount change, captured-company PATCH, reload
  and removal controls were exercised. The corrected money mock displays
  `$2,000.00 − $200.00 + $53.82 = $1,853.82`.
- Spanish controls and layout were inspected. Customer-facing default adjustment
  labels intentionally remain English, like the existing document labels.
- An initial browser mock incorrectly discounted the fuel-inclusive amount;
  only the mock was corrected and the exact totals step was checked again.
  This was not a production calculation change or an application failure.
- Two HMR overlays during code updates were transient; final rendered checks
  and the settled browser view were clean. The final keyboard newline-prevention
  edit did not change measured layout.
- The separate signed-out screenshot utility timed out during capture after
  restart. It is not used as evidence; the inspected authenticated mock-browser
  screenshots above and successful HTTP/health checks are the visual/runtime
  evidence.

Inspected screenshots:
`desktop-1280x900-top.png`, `narrow-390x844-es.png`, and
`desktop-1280x900-totals-corrected.png`.

## Changed files

- Persistence/contracts: `.migration-backup/migrations/0114_invoice_fuel_surcharge.sql`,
  `lib/db/src/schema/invoices.ts`, `lib/db/src/invoiceContracts.ts`.
- API money/projections: `invoiceMath.ts`, new `invoiceSurcharge.ts`, `invoices.ts`,
  `invoiceReads.ts`, `invoiceReadiness.ts`, `invoiceJobActions.ts`,
  `invoiceJobSources.ts`, `invoiceChangeOrderMath.ts`, `invoiceChangeOrders.ts`,
  `invoiceQboBody.ts`, `invoicePdf.ts`, `documents/invoice.ts`,
  `outgoingEmail/invoiceEmail.ts`.
- CRM: shared `EstimateDiscountRow.tsx`, invoice Totals/Details/Revisions/Rail and
  TicketInvoicing components, `InvoiceEditor.tsx`, `AppSidebar.tsx`, new
  `hooks/use-invoicing-counts.ts`, `lib/invoices.ts`, `lib/invoiceSources.ts`,
  English/Spanish locales.
- Tests: new `invoiceSurcharge.test.ts`, `invoiceSurcharge.integration.test.ts`,
  `InvoiceCounts.rendered.test.tsx`; expanded feeder, change-order, QBO, monthly
  and IC12 rendered suites.
- Handoff: ownership map, invoice direction decision memory and this report.

## Safety

Nothing was published. No production writes, real QuickBooks writes, customer
email sends, frozen document regeneration or native mobile changes occurred.
