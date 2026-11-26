# IC6 — payment tracking and QuickBooks changes

## Delivery status and safety

Implementation and automated verification are finished. **The owner explicitly
waived live QuickBooks sandbox verification**, choosing to assess live behavior
in production later. Development had no QuickBooks connections at preflight;
no genuine sandbox connection became available during this work. Mocked
transport tests and seeded CRM payment states are not real QuickBooks payment
evidence. This waiver does not authorize publishing or production operations
as part of this task.

No publishing, production database writes, QuickBooks production writes,
real payments, or customer emails were performed. All external QuickBooks
operations in integration tests were mocked. Temporary test accounts used
synthetic non-credentials, with API workers stopped during those tests.

## Implemented behavior

- `pullPayments(companyId)` reads issued invoices in **200-ID batches**, excluding
  remote voids and including paid invoices materially updated/first observed
  paid in the last 30 days. Unchanged polling never extends that window.
  QBO queries use supported `SELECT *` whole-entity selection; only ID, token,
  total, balance and due date are projected locally.
- Exact decimal-to-integer-cent projection distinguishes unpaid, partial,
  positive-total paid, and zero-total/zero-balance remote voids. Negative,
  over-total and malformed remote amounts/dates fail explicitly.
- Mirrors, payment events and company last-check time commit atomically.
  Disconnected/disabled companies are skipped. Remote IDs are read only when
  successful issuance provenance matches the connected realm/environment.
  Connection replacement during a fetch rolls back observations.
- Missing remote invoices become `qboState=error` with `missing_in_qbo`.
  Payment changes record from/to/total/balance. Differing remote tokens record
  deduplicated drift without rewriting CRM lines, title, discounts, pre-tax
  composition, invoice date, or the known token.
- `paidAt` is the first observed instant of the current paid episode, remains
  stable across polls, clears on reversal and orders the Paid list.
- One company timing owner, `invoice_payment_pulls`, is updated only after
  successful pulls. Six-hour scheduler timers are unref'd, single-flight and
  removed on server close. Company pulls are single-flight too and share the
  invoice QBO writer advisory lock.
- Issued-detail opening and payment-list opening request a nonblocking pull
  only when older than 15 minutes. Read-only status polling detects completion
  and refreshes company/user-qualified list/detail/event caches. Manual
  **Check payments now** forces a check and shows safe errors; headers show
  **Payments checked {time}**.
- Admin/office **Re-push CRM version** uses IC3's body builder, original remote
  ID and issued customer identity. It replaces all lines with `sparse:true`
  and omits `TxnDate`. It never invokes invoice creation.
- An operation=`update` claim and frozen request body commit before writing.
  A 5010 causes at most one re-read/retry; its updated snapshot and distinct
  retry request ID commit before the retry. Uncertain recovery reuses the same
  request/body, not a fresh invoice. Pending/uncertain updates block void,
  acknowledgement and email reservation. Success records result/`repushed`
  and reconciles the known token.
- Admin-only **Accept QuickBooks' change** requires a trimmed note, records
  actor/note/observed token and reconciles the known token. It neither imports
  composition nor writes QuickBooks; the QBO write flag is not required for
  this local acknowledgement.
- Pending/uncertain void claims block re-push, including after a remote void
  response is lost and polling observes drift. Void and re-push both recheck
  their reciprocal claim exclusions at reservation and execution boundaries.
- In QuickBooks includes every issued non-paid invoice, including partial and
  remotely voided states. Both payment lists show mirrored amounts, due and
  invoice dates, delivery/QBO/payment pills; overdue uses Colorado calendar
  days. Paid sorting and the Payment tile use observed paid timing. Partial
  tiles show the remaining balance.
- Exact ownership warning, confirmation of same-invoice re-push and required
  acknowledgement-note controls are localized in English and Spanish. Billing
  users can read/check; office/admin can re-push; only admin can acknowledge.
  No manual Paid control or API setter exists. To invoice and legacy billing
  behavior are unchanged.

## Predecessor interfaces and adaptations

Inspected actual merged IC2 drafts, IC3 issuance/void/recovery/PDF and IC5
Gmail/delivery code, plus their handoffs. Expanded rules' sequential order is
preserved; no monthly-run, feeder, revision, statement or reminder work was
implemented.

- Reused the existing `InvoiceDetailDto`, `invoicePayload`, strict shared
  schemas, captured-company middleware, shared body builder, money parser,
  write flag and sandbox write guard. Existing `setInvoiceStatus` remains the
  only lifecycle writer.
- IC3 already supplied operation=`update` in the push table's allowed values,
  durable request snapshots, connection identity and a request-bound
  `qboRequest` interface. No widening CHECK or replacement push table was
  needed.
- Added separate observed-token evidence: overwriting `qboSyncToken` on pull
  would silently acknowledge unresolved drift. This also prevents duplicate
  drift events on unchanged polls.
- Chose the brief's allowed small timing table rather than a second owner on
  `qbo_connections`. Added nullable observed-paid timing on the invoice; a
  generic `updatedAt` cannot safely serve as the paid date.
- IC5 owns delivery history and immutable issued PDF bytes. Reused its pills
  and preserved the issued PDF snapshot. Its send reservation now also rejects
  pending/uncertain updates, in addition to void claims.
- Re-push freezes the issuance's CustomerRef rather than using a later changed
  customer binding; invoice IDs and customer IDs are realm-local.
- The existing all-invoice list contract remains a bare array. Payment lists
  filter/order client-side as the predecessor did; refresh status has its own
  typed endpoints and does not alter that contract or To invoice's badge.

## Migration proof

New guarded migration: `.migration-backup/migrations/0100_invoice_payments.sql`.

- Adds nullable `invoices.paid_at` and `qbo_observed_sync_token`.
- Creates `invoice_payment_pulls(company_id PRIMARY KEY, last_checked_at)`,
  company FK with cascading deletion. Drizzle declares the actual PostgreSQL
  FK name explicitly for catalog parity.
- Applied with `pnpm --filter @workspace/scripts run migrate` in Development:
  **1 applied, 0 baselined, 114 already up-to-date**.
- Real PostgreSQL test builds minimal predecessor tables in a transaction-only
  disposable schema, executes the new migration **three times**, and inserts
  both timing and observed/paid evidence; transaction is rolled back.
- `pnpm --filter @workspace/scripts run check-schema-drift` passed, including
  required SQL object checks and disposable declaration parity.
- No production migration or SQL-only production object was introduced.

## Verification and baseline deltas

Baseline came from a separate `git archive HEAD` linked to installed
artifact-local dependencies; no stash/reset of working changes. The archive
was removed before final schema checks.

| Check | Result |
| --- | --- |
| Selected original API suites, clean-source baseline | 129 passed, 1 pre-existing 5-second HTTP-flow timeout, 130 tests / 4 files |
| Expanded final invoice/payment/delivery/route suites | **186 passed**, 6 files, 20-second default timeout for network-backed integration cases |
| New payment integration/state/scheduler coverage | Included in the expanded run; real Development PostgreSQL, mocked remote QuickBooks |
| Invoice rendered screens, baseline | **47 passed** |
| Invoice rendered screens, final | **53 passed**, including new lists, amounts, overdue, checked labels, manual refresh, role-gated drift actions and required note |
| Workspace typecheck attempt, baseline/final | **585 / 585 existing diagnostics**, identical normalized file/line/error-code locations; existing API errors stop recursive checks |
| Schema/required objects/declaration parity | **Passed** |
| API build and document-runtime smoke | **Passed**, including two real concurrent PDF renders |
| Running app | API and web workflows running; unauthenticated feature endpoint correctly returned 401; signed-out page rendered |
| Whitespace | `git diff --check` passed |

Coverage includes every payment state, both reversal destinations, stable paid
timing, bounded reversal window, 401 invoices split 200/200/1, disconnected/
feature-off/replaced realms, missing records and event deduplication, malformed
remote records/rollback, single-flight/staleness/manual force, scheduler timer
cleanup and non-overlap, drift evidence, note/actor acknowledgement, sparse
update identity/lines/date preservation, one 5010 retry and a second rejection,
durable retry body, ambiguous recovery, write-flag and foreign-company guards.
Route checks cover auth/company/feature/roles, strict payloads and rejection of
manual payment status.

Completion checks identified and corrected two implementation issues before
delivery: QBO's query language requires whole-entity `SELECT *`, and unresolved
void evidence must exclude re-push at both write boundaries. The revised
payment/issuance suite contains **54 checks** across two files (36 payment and
18 issuance). Its first pass had 53 passes and one incorrect expected error
label in the new void-execution test; that assertion was corrected to the
existing `PUSH_RECOVERY_REQUIRED` response and the affected test passed on its
focused rerun. No application changes followed those runs.

Six new regression cases cover supported query syntax/local-only projection,
pending and uncertain void reservation guards, actual lost void response
followed by payment observation and re-push, and reciprocal execution-boundary
checks. The earlier unknown-update test now explicitly attempts void too.
Revised API typechecking still reports the same 585 diagnostic locations/codes,
with no new errors.

An initial test-launch command forwarded an extra `--` and unintentionally
selected the full API suite. That run was stopped and is **not** the baseline.
Identified disposable fixture connections/companies from the interrupted run
were removed before restarting workers. One incomplete disposable scheduling
workflow blocked the first API startup; removing that identified test fixture
restored startup without changing scheduling code or real company workflows.

Logs are in ignored `generated-artifacts/ic6/`: `baseline-api-selected.log`,
`baseline-client.log`, `baseline-types.log`, `final-api.log`,
`final-client.log`, `current-types.log`, `migrate.log`, `schema-drift.log`,
`revision-api.log`, `revision-correction.log`, `revision-types.log`.

### Test isolation notes

Use `pnpm --filter @workspace/api-server exec vitest run <files>` for targeted
runs, not `pnpm ... test -- <files>`: the latter's extra separator can cause
Vitest to run the entire integration suite. Stop development API workers
before fake-token tests, and restart only after fixture cleanup. If a run is
interrupted, identify its synthetic fixtures from that test's source and delete
only those exact guarded records; never bulk-delete companies by a broad
prefix. Remove isolated source archives before schema checks, which reject
additional Drizzle configs even inside ignored output directories.

## Browser evidence and waived sandbox verification

Signed-out screenshot: `generated-artifacts/ic6/signed-out-app.jpg`.
One signed-in browser pass used a disposable development company/admin/customer
with partial, paid and drift invoice fixtures. Verified:

- In QuickBooks list: partial and drift rows, mirrored amounts, red overdue
  date, delivery/QBO/payment pills and checked time.
- Manual check while disconnected: inline **QuickBooks isn't connected**,
  no lost rows.
- Partial tile: **Partially paid ($40.00 left)**; paid list/date and tile:
  **Paid Nov 25, 2026**. Composition stayed read-only, no manual Paid action.
- Exact drift ownership warning; acknowledgement confirm disabled until a note
  is entered; re-push confirmation describes same ID/no new invoice/date
  preservation.
- The re-push guard rejected the fixture because it has no verified issuance
  connection, with the original drift/token/amounts and invoice count unchanged.
  The shared error copy was then generalized from “not voided” to cover re-push
  accurately in both languages.
- Desktop and 390×844 drift controls fit without horizontal overflow.

All screenshots below are **seeded fixture evidence, not sandbox payments**:

- `02-partial-detail-FIXTURE-sent-tile-corrected.png`
- `03-paid-detail-FIXTURE-not-sandbox-evidence.png`
- `04-drift-accept-note-enabled-FIXTURE.png`
- `05-drift-detail-desktop-FIXTURE.png`
- `06-drift-detail-phone-390x844-FIXTURE.png`

They live under ignored `generated-artifacts/ic6/`. An initial capture named
`01-...PRE-FIX...` had an inconsistent seeded delivery-state value; the fixture
was corrected before the retained partial-state capture. No delivery code was
changed to accommodate it. The disposable company/user/session and all related
records were removed after verification; temporary plaintext fixture credentials
were deleted. No QBO connection was seeded for the browser.

**Not performed; explicitly waived by the owner:** issuing a disposable invoice
through IC3 against a live QuickBooks sandbox, applying partial/full sandbox
payments, making an out-of-band sandbox edit, and capturing the resulting real
CRM states. The owner stated that sandbox testing was unnecessary and elected
to assess behavior in production later. No production operations were performed
to replace this evidence, and no live integration success is claimed.

## Changed-file inventory

- Migration: `0100_invoice_payments.sql`.
- Shared database/contracts: `lib/db/src/schema/invoices.ts`,
  `lib/db/src/invoiceContracts.ts`.
- API: `src/services/invoicePayments.ts`, `invoicePaymentState.ts`,
  `invoicePayments.integration.test.ts`, `invoiceQbo.ts`, `invoiceEmail.ts`;
  `src/routes/invoices.ts`, `invoices.test.ts`; `src/index.ts`.
- CRM: `src/lib/invoicePayments.ts`, `invoices.ts`;
  `src/components/invoices/InvoicePayments.tsx`, `InvoiceQbo.tsx`,
  `InvoiceTable.tsx`; `src/pages/InvoicingHub.tsx`, `InvoiceEditor.tsx`,
  `InvoiceCenter.rendered.test.tsx`; English/Spanish locales.
- Documentation: this report, draft API contract and data-ownership map; durable
  test-launch/archive safety note.
