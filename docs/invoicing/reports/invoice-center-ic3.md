# Invoice Center IC3 — implementation and verification

## Scope and safety

Implemented the expanded shared rules and IC3 attachment against the merged IC2
editor, IC1 ledger/status writer, IC4 document renderer and customer-sync gates.
Legacy billing, feeders, sending, payment polling, revisions and monthly runs are
unchanged. Send and Revise remain hidden. Nothing was published. No production
database or production QuickBooks writes were performed.

**Sandbox blocker:** the configured QBO environment is `production`. After
removing this run's synthetic fixtures, Development has **no QBO connection
rows**, so there is no positively verified sandbox/disposable QuickBooks company.
No real customer invoice or company flags were repurposed. External pushes,
QuickBooks screenshots and real sandbox void verification were intentionally
not attempted. The independent PostgreSQL tests replace QuickBooks and storage
I/O; browser evidence is explicitly marked as mocked local CRM evidence.

## Integration decisions and deviations

- Followed merged names/interfaces: `invoicePayload`, `mutateDraft`,
  `setInvoiceStatus`, the shared `allocate` helper and existing direct API client.
- Readiness uses the existing `in_sync` customer state, company initial baseline
  and open-review state, plus only active cached item bindings. Contract categories
  remain unlinked until their later slice. No settings changes were added.
- **Durability correction:** committing a pending ledger row in the same
  transaction as the remote call cannot survive rollback. Instead, a first
  company-serialized invoice-lock transaction commits the claim and reviewed
  request/snapshots. A second transaction takes the same locks and holds them
  during network work and atomic issuance. Uncertain attempts cannot create again
  or mutate/cancel the draft; they only look up/adopt.
- A private ownership marker and customer identity distinguish an existing
  owned invoice from an unrelated DocNumber collision, even with a pending claim.
  A deterministic QBO `requestid` supplies an additional remote idempotency layer.
  The claim pins realm/environment; the QBO client rechecks these before requests
  and after OAuth refresh. OAuth credentials still commit independently.
- **Storage namespace correction:** independent company sequences can both issue
  `PR-1001`, so the private key is
  `invoices/{companyId}/{number}/r{revision}.pdf`, retaining the requested
  number/revision suffix without cross-company overwrites.
- Issuance freezes billing/location, writes designated QBO mirrors, status/live,
  attribution, event and success ledger atomically. PDF work follows commit and
  retries separately. A previously uploaded object is adopted without re-render.
- The list retains IC2's two-query readiness summary; detail and push perform
  authoritative QBO readiness checks. In QuickBooks shows issued `unpaid` only,
  with QBO state and balance. Partial-payment behavior remains for later work.
- This run initially invoked the package test command with an extra separator,
  which selected unrelated suites. It was stopped, then rerun with explicit
  artifact-local Vitest paths. Only synthetic companies created by that aborted
  run, identified by exact time range and known fixture names, were removed.
  One such incomplete scheduling fixture initially blocked API startup; after
  removing it, the managed API workflow started successfully. No scheduling code
  or actual customer records were changed.

## Verification

Baseline is an isolated `git archive HEAD` with original source/tests, linked to
the same installed dependencies. Nothing was stashed or reset.

- Original focused API suites: **165 passed** (math, drafts, IC2 integration,
  document model, route guards). The initial archive omitted historical migration
  files; after adding those files the original draft integration suite's 29 tests
  passed. Other baseline passes remain valid.
- Updated focused API suites: **202 passed** across the completed suite and
  targeted follow-up checks (**+37** over baseline). New/updated checks cover exact request bodies, labor category remainder
  allocation, decimal conversions, foreign numbers, simultaneous calls,
  timeout recovery, actual PostgreSQL rollback after remote success, frozen
  uncertain drafts, designated mirrors/reconcile mismatch, safe failures,
  issued PDF single storage/render and retry, source uniqueness/mirror release,
  void stale-token retry limits, role/company/flag and sandbox-only dev guards.
- Original rendered invoice suite: **26 passed**; updated suite: **36 passed**.
- Supplemental QBO client suite: **38 → 40 passed**, including new checks that
  changed realm/environment stops before token refresh or external requests.
- Completion review identified and corrected two additional safety sequences:
  a recovery GET 403 can no longer downgrade an uncertain create or unlock edits;
  void must verify the successful issuance's realm/environment, including before
  the first void claim. Missing issuance provenance fails closed. Regression
  tests check no additional create and no wrong-realm remote request.
- Library declarations build successfully.
- API typecheck: **585 pre-existing diagnostics before and after**, zero new
  diagnostics (the existing object-storage diagnostic only moved two lines).
  CRM typecheck: **183 existing diagnostics**, none in changed invoice files.
  Full-workspace checking remains blocked by pre-existing errors; it is not
  reported as passing.
- One browser-mocked local CRM journey passed: warning acknowledgement and
  captured-company headers; discounted/plain issued views; required void reason;
  mismatch figures; Make PDF transition. No real API mutation or database write
  occurred in the browser pass. The PDF preview itself was not opened there;
  stored retrieval is covered by service/API tests.
- Local CRM screenshot evidence (all synthetic, not QuickBooks screenshots):
  `generated-artifacts/ic3/screenshots/01-discounted-issued-BROWSER-MOCKED-LOCAL-CRM.png`,
  `04-plain-issued-BROWSER-MOCKED-LOCAL-CRM-fullpage.png`,
  `05-mismatch-pre-pdf-BROWSER-MOCKED-LOCAL-CRM-fullpage.png`.
  The banner's advisory wording was subsequently corrected to avoid suggesting
  unsupported re-push of a void invoice or editing CRM-owned charges in QuickBooks.
- Both managed API and CRM workflows are running. Proxy checks return 200 for
  the CRM and 401 for signed-out invoice access, as expected. The API build also
  passed its two concurrent real Chromium PDF runtime probes. A standalone
  screenshot attempt timed out; the browser pass supplied the usable evidence.
- Migration `0098_invoice_push_recovery.sql` applied through the strict
  Development runner: one applied, 112 already current. It adds only nullable
  request snapshot, realm and environment columns to the existing attempt
  ledger; no new commercial owner/table/check was introduced. Replaying the SQL
  twice inside a transaction succeeded and all three columns were confirmed.
  No historical migration was modified or renamed.
- The first schema validation attempt detected an archived baseline Drizzle
  configuration in ignored output, not missing database columns/extensions.
  The temporary source archive was removed; baseline logs/results were retained.
  The full configured chain then passed: required extensions, schema drift,
  required SQL objects and disposable declaration parity. All **18** invoice
  lifecycle integration tests passed after the recovery/void corrections, and
  a fresh API typecheck retained the identical 585 baseline diagnostics.
- Detailed local logs and ignored evidence: `generated-artifacts/ic3/`.

## Sanitized sample create body

Synthetic discounted manual PR example, cents-derived values only. CRM gross
subtotal $200.01; labor discount $0.01; total discount $5.00; pre-tax $195.00.
The number contains no revision; no BillEmail or tax lines are sent.

```json
{
  "CustomerRef": { "value": "sandbox-customer" },
  "DocNumber": "PR-1001",
  "TxnDate": "2026-11-25",
  "Line": [
    {
      "DetailType": "SalesItemLineDetail",
      "Description": "Landscape work",
      "Amount": 100.01,
      "SalesItemLineDetail": {
        "ItemRef": { "value": "landscape_labor" },
        "Qty": 1, "UnitPrice": 100.01
      }
    },
    {
      "DetailType": "SalesItemLineDetail",
      "Description": "Irrigation work",
      "Amount": 100,
      "SalesItemLineDetail": {
        "ItemRef": { "value": "irrigation_labor" },
        "Qty": 1, "UnitPrice": 100
      }
    },
    {
      "DetailType": "SalesItemLineDetail",
      "Description": "Labor discount",
      "Amount": -0.01,
      "SalesItemLineDetail": {
        "ItemRef": { "value": "landscape_labor" },
        "Qty": 1, "UnitPrice": -0.01
      }
    },
    {
      "DetailType": "DiscountLineDetail",
      "Description": "Discount",
      "Amount": 5,
      "DiscountLineDetail": { "PercentBased": false }
    }
  ],
  "ApplyTaxAfterDiscount": true,
  "CustomerMemo": { "value": "Local IC3 proof\nMemo\nPO T-1" },
  "PrivateNote": "CRM invoice synthetic-invoice revision 0",
  "EmailStatus": "NotSet"
}
```

## Changed-file inventory

- `.migration-backup/migrations/0098_invoice_push_recovery.sql`
- `lib/db/src/invoiceContracts.ts`, `lib/db/src/schema/invoices.ts`
- API `src/services/`: new `invoiceQbo.ts`, `invoiceQboBody.ts`,
  `invoiceReadiness.ts`, `invoicePushGuard.ts`, `invoiceIssuedPdf.ts`,
  `invoiceSourceSync.ts`; updated `invoices.ts`, `invoiceReads.ts`, `qboClient.ts`.
- API `src/objectStorage.ts`, `src/routes/invoices.ts`,
  `src/routes/invoices.test.ts`; new `invoiceQbo.integration.test.ts`,
  `invoiceQboBody.test.ts`; updated `qboClient.test.ts` and prior IC1/IC2
  integration readiness assertions.
- CRM `src/pages/InvoiceEditor.tsx`, `InvoicingHub.tsx`,
  `InvoiceCenter.rendered.test.tsx`; new `src/components/invoices/InvoiceQbo.tsx`;
  updated `InvoiceSideRail.tsx`, `InvoiceTable.tsx`, `InvoiceTotalsCard.tsx`,
  `src/lib/invoices.ts`, `src/i18n/locales/en.ts` and `es.ts`.
- This report, the draft API contract, data-ownership map and durable transaction
  lesson/index.
