# Invoice Center IC11 — monthly customer statements

## Owner-approved acceptance scope

The owner approved finishing IC11 on its automated tests and synthetic
screenshots. The live statement send check is **waived for this task and deferred
to an owner test after publishing**. No publishing is authorized or performed by
this task. Read-only Development metadata showed
**zero QuickBooks connections and zero connected, active approved shared Gmail
senders**. No credentials were copied from production.

The owner supplied the authorized recipient in chat. No actual email was sent.
The owner confirmed QuickBooks and Gmail will not be connected in Development.
The deferred owner test must verify the actual invoice ownership shape, preview,
ordered attachments and owner-only receipt after publishing, under separately
approved test setup and rollout permissions. No real customer opt-in or broader
statement send is approved here. Synthetic fixtures below do not establish how
real PNC invoices are attached.

The owner separately approved the **exact IC10 SN2 schema exception** for IC11.
The one-off IC11 gate reuses IC10's pinned 93-entry count and complete-definition
SHA-256 `eb3bb097fc384cdc3f10e64354bd3b444b85475175bc60638339ec5ad747ce5f`,
including its existing object/direction restrictions. Changed, new or unrelated
differences fail. SN2 objects and the ordinary strict checker are untouched.
Column/schema, extension and required-SQL prerequisites remain strict. This
exception is task-scoped, not a general Snow exemption.

## Implemented behavior

- Dedicated admin/office Billing switch, **Send a monthly statement**. Migration
  defaults every customer to off. Generic customer schemas do not expose a
  writable opt-in field.
- One `ST-YYYY-MM` per company/customer/month. First-of-month, number, sent
  evidence, company-isolated references, unique membership and NULL-safe
  exactly-one source identity constraints. No money columns on either table.
- Idempotent concurrent month builds and additive refresh. Issued CRM invoices
  use transaction month: MA/SN initially selected, PR not selected. QuickBooks
  reads include the master and cached direct sub-customers, excluding every
  QuickBooks invoice ID already owned by this company's CRM invoices.
- Saved selection/order survives refresh. Missing external or no-longer-issued
  CRM records remain visible, with unknown balances rather than invented zeroes.
  Unknown balances/missing PDFs block send.
- Source identity also binds to the original QuickBooks realm, environment and
  customer link. A reconnect or customer rebind cannot reinterpret persisted
  realm-local invoice IDs.
- Display-only MA leading FB codes, external line descriptions/sub-customer
  names and selected PR frozen work-location codes. Unassigned lines and
  residual amounts remain counted. SN never creates a branch column.
- Screen totals and balances stay live even after delivery. Paid requires a
  nonempty selection of fully paid positive-total invoices; an empty selection,
  unknown source or externally voided zero-total invoice is not Paid. Only the
  delivered PDF freezes money.
- Runs rail, list, opted-in-customer New action with Denver last-month default,
  complete detail/selection/checks/payment views, authorized canvas PDF preview
  and send dialog. English/Spanish text and company/user query isolation.
- Shared document kit statement template, rendered PDF golden and multi-page
  footer/page-number/mountain clearance verification. Its two independent tables
  use native repeating-header print flow, not the single-pricing-table paginator
  that moves a totals block.
- Approved shared Gmail reservation/receipt path with `statement_email` routing.
  Exact attachment grouping: statement, selected stored CRM PDFs, selected
  QuickBooks-owned external PDFs. A named external-PDF failure blocks transport.
  Binary Accept is opt-in; existing JSON callers keep their default.
- A committed hidden communication claim prevents concurrent sends and freezes
  edits before transport. Definitive rejection releases the unsent claim;
  ambiguous delivery or receipt failure retains it. Gmail acknowledgement is
  committed with customer-thread attribution and sent evidence. A successful
  send does not make another remote read that could misreport delivery failure.

### Deliberate storage safety difference

The brief's flat `statements/{number}.pdf` key collides because monthly statement
numbers intentionally repeat across customers and companies. Actual private
objects use `statements/{company}/{customer}/{number}.pdf`; the attachment name
remains exactly `{number}.pdf`. This follows the existing immutable invoice PDF
isolation policy and prevents overwriting another customer's historical PDF.

## Migration proof and safety

Added `.migration-backup/migrations/0107_statements.sql`; existing migration names
were preserved. The standard migration runner applied **one** pending migration
in Development: `1 applied, 0 baselined, 121 already up-to-date`.

The disposable socket-only PostgreSQL launcher:

1. Clears inherited environment and verifies its private database/user/port.
2. Creates the current declaration schema, removes only the new slice's objects
   in that empty private database, then applies the new SQL twice.
3. Exercises constraints and services against that disposable database.

Post-migration Development counts: **0 statements, 0 opted-in customers, 0
QuickBooks connections, 0 approved connected senders**. No actual customer
setting was enabled. No production queries/writes, publishing, applying
payments, QuickBooks writes, IrrigoPro changes or IR renumbering were performed.

## Verification

### Backend: 185 passing tests

The isolated database run passed **183 tests across nine files**:

- statements integration: 26
- statement branches/math: 16
- statement document HTML/rendered PDF golden/pagination: 3
- existing invoice math/feeders/revisions/change-order math/change-orders/email:
  138 combined

An additional standalone QuickBooks transport regression passed **2 tests**,
confirming default JSON Accept and explicit PDF Accept with byte preservation.
That makes **47 new + 138 existing = 185** backend/document checks.

```sh
bash artifacts/api-server/scripts/test-ic11-postgres.sh \
  src/services/statements.integration.test.ts \
  src/services/statementBranches.test.ts \
  src/services/documents/statement.test.ts \
  src/services/invoiceMath.test.ts \
  src/services/invoiceFeeders.integration.test.ts \
  src/services/invoiceRevisions.integration.test.ts \
  src/services/invoiceChangeOrderMath.test.ts \
  src/services/invoiceChangeOrders.integration.test.ts \
  src/services/invoiceEmail.integration.test.ts
pnpm --filter @workspace/api-server exec vitest run src/services/qboClient.accept.test.ts
```

Coverage includes malformed/partial/both identities, cross-company references,
duplicate months/items, invalid numbers/months/sent evidence, concurrent build,
retained selections, missing external records, live mirror changes, unpaid
contract checks, reconnect guards, zero-selection/void protection, route
login/role/flag/company/input guards, all branch sources and unassigned residuals,
attachment order/bytes, missing external PDFs, approved sender requirement,
definitive/uncertain failure, receipt rollback and concurrent send.

### Frontend: 184 passing rendered tests

`pnpm --filter @workspace/highplains-crm run test:invoice-center`
passed **184 tests across ten files**: **16 new statement interactions + 168
existing invoice/settings/navigation/estimate checks**. New coverage includes
list/new/detail/selection/checks/preview/send, unavailable sender, sent/paid
states, settings, roles/flags and stale company protection. The month control
defaults to last month but accepts any valid month, rather than imposing an
unrequested previous-twelve-month restriction. Header branch count/PO, the
Preview statement focus action, source counts/sent dates in the list and
explicit branch-matching wording are also exercised.

### Types and schema

- Shared declarations: `pnpm run typecheck:libs` passed.
- API: **585 baseline / 585 final** existing diagnostics. No new diagnostic
  locations or codes. Four normalized message payloads differ only in Zod type
  member ordering. Original baseline was captured before edits; an isolated
  built HEAD archive was also used without stashing the working tree.
- CRM: **183 baseline / 183 final** existing diagnostics, no normalized changes.
  The retrospective original-source baseline included sibling imports and built
  shared declarations; its temporary source archive was removed after checking.
- `pnpm --filter @workspace/scripts run check-schema-drift`: column parity and
  required SQL objects pass; declaration parity fails on exactly **93 existing
  Snow-only catalog entries**. There are no statement-related catalog
  differences after aligning the new foreign-key names.
- Owner-approved completion command:
  `pnpm --filter @workspace/scripts exec tsx ./src/check-ic11-schema.ts`.
  It retains the same exact SN2 approval as IC10; the normal strict command is
  unchanged and must be restored as the completion command after this task.
  The IC11 command **passed** with exactly the original 93 entries and matching
  fingerprint; all strict prerequisites passed. The existing exact-exception
  validator's **8 regression checks passed**, including rejection of changed,
  additional, unrelated and malformed findings. Local execution evidence is in
  `generated-artifacts/ic11/owner-approved-schema.log`.
- `git diff --check` passes.
- API and web workflows restarted after the coherent production-code batch.
  Web was restarted after final frontend corrections. API build/start and document-runtime warmup passed; `/api/healthz`
  returned 200 and unsigned `/api/statements` returned 401.

Full local logs and synthetic PDF evidence are ignored under
`generated-artifacts/ic11/`. They contain no actual provider credentials.

## Sandbox ownership evidence

The real-PostgreSQL integration fixture uses a parent and two cached direct
sub-customers; one issued CRM MA invoice owns one QuickBooks ID. The mocked
QuickBooks month response includes two external invoices, one on the master and
one on a sub-customer, plus CRM-owned and unrelated-customer exclusion cases.
The fixture proves those shapes are supported, **not** that PNC uses either
shape. There is no connected live sandbox from which to make that observation.
External attachment tests use QuickBooks-PDF-shaped bytes from the mocked
QuickBooks PDF endpoint, not CRM-regenerated external invoices.

## Browser evidence

One synthetic, fully intercepted browser pass passed for list/new/detail,
selection/refresh, real canvas PDF bytes, blocked send and desktop/phone
screenshots. **This is not the required live sandbox or live Gmail proof.**

Observed: company header on build/selection/refresh/preview; selection changed
the amount due and unticking restored it; refresh updated the rows; canvas
rendered the actual golden PDF; missing-sender confirmation was disabled; **zero
send POSTs** occurred. At phone width 390, document width stayed 390: table/rail
overflow was contained, with no page-level horizontal overflow. Desktop invoice
Balance can require horizontal scrolling inside its table.

Captured files, all under `generated-artifacts/ic11/screenshots/`:

- `01-statements-list.png`
- `02-new-statement-panel-default-month.png`
- `03-detail-desktop-1440.png`
- `04-detail-after-refresh.png`
- `05-send-dialog-blocked-desktop.png`
- `06-detail-phone-390-fullpage.png`
- `07-canvas-pdf-preview-desktop.png`
- `08-mockup-statements-list.png`
- `09-mockup-statement-detail.png`

Limitations: screenshot fixtures serve a fixed golden PDF, so that mocked PDF
does not regenerate when UI selection changes. The optional PR row's mocked
source metadata was external and the mocked refreshed invoice was unticked;
those are fixture limitations, not observations of backend classification or
refresh defaults. Actual backend tests cover those facts. No real PNC ownership
can be inferred from either mockup samples or browser fixtures. The Billing
setting was covered in rendered/API tests, not this browser journey.

After that pass, small frontend corrections added header branch count/PO,
the explicit Preview action, list source counts/sent dates and translated
branch-matching wording. The restrictive month select was replaced with a
native month control retaining the same last-month default. Final rendered
coverage (184 tests) and the proxied Vite module-transform check passed.
The screenshots show the preceding visual state, not those final small edits.
The owner accepted synthetic screenshots for IC11 completion; the deferred
post-publishing owner test should capture fresh evidence.

## Changed files

- Schema/contracts: `lib/db/src/statementContracts.ts`,
  `lib/db/src/schema/statements.ts`, shared schema/index/invoice declarations,
  DB package export and CRM shared schema.
- API: `src/routes/statements.ts`, route registration,
  `services/statements.ts`, `statementSources.ts`, `statementBranches.ts`,
  `statementPdf.ts`, `statementEmail.ts`, shared
  `documents/statement.ts`, `outgoingEmail/statementEmail.ts`,
  `qboClient.ts`, `gmailReceipt.ts`, `mailboxCleanup.ts`, `objectStorage.ts`.
- UI: `pages/StatementsPage.tsx`, `lib/statements.ts`,
  `components/customer/StatementSettingCard.tsx`, Billing page, App routes,
  Runs navigation model, reusable authorized PDF preview and both locales.
- Verification: disposable PostgreSQL launcher, integration/math/document/
  transport/rendered tests and PDF text snapshot; frontend invoice-center test
  command includes Statements.
- Documentation: ownership-map statement rows, this report, shared PDF
  paginator integration lesson.
- Owner-approved completion tooling: `scripts/src/check-ic11-schema.ts`, reusing
  the existing exact IC10 exception validator without changing its approval.
