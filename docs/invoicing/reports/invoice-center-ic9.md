# IC9 — safe same-number invoice revisions

## Implementation

Implemented against the merged IC3 durable-create/PDF, IC5 Gmail, IC6 sparse
update/payment, IC7 monthly and IC8 job-source interfaces. No predecessor owner
was replaced. The company `invoiceCenter` flag and captured-company access
boundary remain in force.

- Admin/office `POST /api/invoices/:id/revise`; exact paid-invoice 409 message;
  partial-payment warning. One open draft, original sequence and QuickBooks ID.
- Copy all headers, discounts, location, line/source/rate/section provenance and
  source-context snapshots. Live claims move through `setInvoiceStatus` only.
  Both rows record start/cancel events. The previous issued composition and
  document stay effective until promotion.
- Cancellation keeps the draft and events, releases its claims and restores the
  predecessor's claims transactionally. Cancelled revision ordinals are not
  reused; a later attempt takes the next unused ordinal, not another number.
  Revision source lines cannot be removed to release an issued obligation.
- Revision push dispatches to the merged `updateQboInvoice`, never create.
  Durable identity is `inv:{id}:r{revision}:update`. Long provider request IDs
  use deterministic SHA-256 base64url plus retry identity (49 characters);
  existing short request IDs stay unchanged. Same remote Id and DocNumber,
  no TxnDate in sparse updates, at most one
  5010 refresh/retry. A fresh paid/voided remote invoice is rejected.
- Durable claims precede external writes. Pending/uncertain updates freeze
  edits and cancellation. Failure preserves issued/draft state; successful
  promotion, mirrors, snapshots, source sync and events commit atomically.
- Starting revisions blocks on pending sends/remote operations. Open revisions
  block predecessor sends, voids and drift re-pushes.
- Issued PDFs retain the predecessor's company namespace:
  `invoices/{company}/{number}/r{revision}.pdf`, rather than introducing
  cross-company number collisions. Main and continuation headers show Rev.
  Superseded PDFs remain authorized/readable and existing bytes are reused.
- Revised email wording uses the immediate predecessor's latest **successful**
  send date only. Failed/unsent predecessors use ordinary source wording.
- Editor permissions, same-number banner, partial warning, What changed counts/
  before-after totals, cancellation and read-only revision links are connected.
  Sent history exposes sends throughout the family. Lists select the current
  workspace and fall back to the issued row after cancellation; number search
  works. Job/campaign mirrors count the issued predecessor as effective during
  editing rather than double-counting the revision.

## Migration proof

New guarded, rerunnable `0105_invoice_revisions.sql` creates the two replacement
unique indexes before dropping the old index:

- `invoices_issued_number_idx`, issued/void rows only.
- `invoices_draft_number_idx`, draft rows only.

The real PostgreSQL test builds IC1's tables from migration SQL in a disposable
schema, applies IC9 twice and proves issued+draft coexistence, duplicate-draft
rejection, duplicate-issued rejection and issued+void rejection.

Development migration: **1 applied, 0 baselined, 117 already up-to-date**.
After SN1 reserved 0103/0104, the owner explicitly requested renumbering IC9's
unmerged migration to 0105. Its SQL is unchanged; all test references use 0105.
SN1's migrations and source files were not edited. Any earlier Development
tracking row for the prior IC9 filename is retained; replay is idempotent.
Renumbered migration replay in Development applied 0105 successfully (one
applied, zero baselined); all 18 revision tests passed using the new filename.

## Automated checks and baseline

Evidence is retained in ignored `generated-artifacts/ic9/`.

- A verified socket-only disposable PostgreSQL cluster is bootstrapped from the
  declarations, with no managed connection settings inherited by child tests.
- Isolated HEAD baseline: **220 passed, one fixture-environment failure** in
  221 backend tests. The one failure was the private-storage rejection test
  expecting a configured directory; it passed unchanged with a synthetic local
  `PRIVATE_OBJECT_DIR` (no App Storage I/O).
- Delivered full run: 232 passed, the same environment failure and one new
  assertion failure. The new assertion selected an already non-editable campaign
  source instead of a monthly source; the assertion was corrected to exercise
  revision-specific source retention.
- Initial final affected run: **69 passed** (18 QBO + 36 payment + 15 revision tests).
  The final revision-only run after tenant/flag guard assertions also passed
  **15/15**. Completion-review fixes then passed **71/71** (18 QBO + 36 payment
  + **17 revision tests**). The subsequent full run passed 238/239; its new monthly
  case used an invalid MA/labor fixture category. After correcting that fixture
  to Grounds contract, the final revision-only run passed **18/18**, including
  the monthly lifecycle. Together, **239 unique backend checks** passed;
  this is combined evidence, not one aggregate green run.
- Rendered client baseline **69 passed → 75 passed**, covering permission rules,
  partial warning, banner/diff, frozen date, retained cancellation, read-only
  history, stored-PDF action and both sends.
- Rebuilt shared declarations before both isolated baseline and delivered
  typechecks: **API 585 → 585**, **client 183 → 183** existing diagnostics.
  API diagnostic wording contains archive-path and union-order differences;
  no new invoice diagnostics were introduced. This does not claim that the
  repository-wide typechecks pass.
- Both managed development workflows start; the API build verifies concurrent
  real document renders. Required extensions, missing-column drift and required
  SQL-object checks passed.

### Outstanding validation and sandbox acceptance

The strict declaration-parity part of `check-schema-drift` failed on **28
unrelated Snow catalog differences initially, 29 at completion validation** in the shared Development
database by parallel Snow work. Differences cover equipment snow roles, a
season key and `snow_season_equipment`; none concern invoice objects. These
objects were not dropped, copied into this task or ignored. At that checkpoint
full schema validation was **not passing**. The owner subsequently confirmed
SN1 merged to main; completion sync now reruns validation with those declarations.

There is **no usable connected QuickBooks sandbox** in Development. The only
connection encountered belonged to an interrupted disposable IC3 fixture; that
fixture was removed. A real issue/revise/quantity+discount/update/owner-address
send and QuickBooks before/after screenshots have **not been performed**.
Mocked-transport proofs are not a substitute for this acceptance check.
On 2026-11-29 the owner chose to defer this external acceptance check and stated:
“we will test in the production environ ment”. Production acceptance will be
owner-run after integration; this is not authorization for the agent to publish,
send test emails or edit production QuickBooks. The missing sandbox evidence is
an explicitly approved deviation, not a passing external test.

## Completion review fixes

The completion review identified the provider's 50-character request-ID limit
and a recovery guard ordering issue. Both were fixed:

- Keep full durable database attempt keys while deterministically bounding the
  provider's request ID and retaining retry identity. Transport mocks enforce
  the actual length limit, successful revision tests assert the unchanged
  database key and stale-token tests verify distinct bounded retry IDs.
- Load unresolved durable updates before applying new-update paid eligibility.
  If QBO accepted a reduced invoice and payment polling marks the predecessor
  paid before local promotion, recovery still replays the exact frozen request.
  New paid-invoice updates remain forbidden.
- Real-database regressions cover both remote success/local promotion rollback
  and remote success/lost response, followed by actual payment polling, edit/
  cancellation freezing and successful promotion with the same provider ID.
  The mock replays cached responses, proving no second remote mutation.
- The second completion review found that monthly preview independently summed
  both the issued predecessor and revision draft. The preview and invoice list
  now share current-row selection, applied before row details, totals and send
  actions. A real-database monthly lifecycle test verifies one row/one amount
  before revision, after creation and amount edits, after cancellation and after
  successful promotion. Issued fallback returns after cancellation; the draft
  hides predecessor actions while open.

## Browser evidence

The single signed-in browser journey used an isolated office company/customer
and synthetic issued invoice, no provider connection and `qbo_write=false`.

Verified normal login, office-only revise entry, partial-payment warning,
same-number Rev 1, quantity 2→3, 10% discount, edited pre-tax total $100→$135 and
persistence after reload. The original stayed issued/read-only at $100.
Cancellation retained the reason, cancelled row and history. Reopening the
original and revising again produced Rev 2 on PR-1001, not another number.

The first pass found that the draft totals card displayed copied **current
QuickBooks mirrors** as if they were the new revision total. Fixed the display
to show the edited pre-tax total, pending tax and no issued QuickBooks total
until successful push. The server does not invent/recompute QBO-owned money.
Added rendered regression assertions; both client suites still pass 75/75.
Continuation of the interrupted browser pass verified the fix and completed the
remaining cancellation/history steps; no second broad browser pass was run.

Evidence:
- `generated-artifacts/ic9/revision-editor-populated.png`
- `generated-artifacts/ic9/revision-cancelled-history.png`
- `generated-artifacts/ic9/browser-cleanup.log`

The browser reported transient 502 resource messages during reload/HMR, but no
page errors; final pages and saved data were correct. A separate signed-out
screenshot attempt timed out; signed-in screenshot evidence above was captured
successfully. The normal development API/CRM workflows are serving.

Cleanup audit: **3 disposable invoice rows, 0 QBO pushes, 0 email sends** before
removing the test company/customer/user/invoices/session and local login file.
The interrupted baseline's exact abandoned IC3 company was also removed; no
other company was changed for test cleanup.

## Safety and changed areas

No publishing, production SQL, production QuickBooks edits, credit memos,
supplemental invoices or statements. No customer test emails or real QuickBooks
writes. Only disposable development fixtures and mocked external transports.

Changed areas: invoice migration/schema/contracts; lifecycle/status guard,
reads/diff, QBO update, issued PDF, payment/source mirrors and email composition;
invoice routes; editor/details/QBO/history/cancel components; English/Spanish
copy and cache refresh; real-PostgreSQL and rendered client tests; invoice API
and ownership documentation.
