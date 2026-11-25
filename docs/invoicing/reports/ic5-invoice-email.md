# IC5 — branded invoice email delivery

## Result and safety boundary

Implemented PR, MA and SN issued-invoice preview/send through Gmail, with the
stored issued PDF and the existing M-family layout. Delivery controls are
behind the company Invoice Center flag and existing billing permissions.

**The allowed live development send was blocked:** no approved connected shared
`info@highplainsprop.com` sender exists in Development. No substitute mailbox was
used. No actual email, real-customer email, QuickBooks write, production write,
or publishing occurred. The browser verified the disabled-sender path rather
than claiming a successful delivery. A connected approved development sender is
required to finish the live Gmail/Threads proof, using only the owner address
authorized in the brief.

All real-database transport tests mock Gmail; their thread/receipt assertions
are not represented as live-mail evidence.

## Delivery and data behavior

- Reserves a hidden Gmail communication with an RFC Message-ID and an
  `invoice_sends` claim before calling transport. Claim insertion, invoice
  eligibility, actor and sender checks run under the invoice row lock.
- Definitive rejections delete the hidden reservation, leave an attributed
  failed attempt/event and permit retry. Uncertain transport retains the hidden
  claim, records the failure safely and blocks another send. Failed receipt
  persistence retains the claim too; Gmail is never automatically retried.
- Reuses `persistGmailReceipt` including Sent-folder import merging and replaced
  provider identities. Each acknowledged message has exactly one visible
  communication and linked send attempt. Receipt cleanup protects the invoice
  reference, as it already protects estimate references.
- Gmail only, approved shared info sender only; no SendGrid fallback. Attachment
  bytes come from the authorized stored issued-PDF reference, not a fresh render.
- Recipients are validated, split on commas/semicolons, trimmed and deduplicated
  case-insensitively. Defaults use the company-qualified QuickBooks customer
  cache. Dialog edits never update QuickBooks or customer contact data.
- Layout includes optional escaped staff note, invoice identity, due date,
  available project/period facts, PO, gross subtotal, nonzero labor and total
  discounts, mirrored tax, and mirrored balance as Amount due. Documents payment
  instructions/check wording are reused; there is no pay-online link or
  published ACH detail.
- Subject/note changes refresh a script-disabled sandboxed preview. Invalid or
  absent recipients, uncommitted address input, preview errors, retained claims,
  missing sender, and in-progress sends cannot send. Dialog dismissal is blocked
  during sending. Missing PDFs direct staff to the existing Make PDF path.
- Send/re-send history includes dates and recipients. Issued view, Sent tile,
  In QuickBooks delivery pills and unsent-row action are wired to real services.
- Voiding and sending cannot overlap. Existing invoice list query budget remains
  two queries; latest successful delivery is projected in the existing read.
- Adds editable Snow invoice, Revised invoice and Statement wording. Revised
  invoice and statement sending are not implemented. Existing wording/catalog
  behavior remains unchanged with Invoice Center off; new keys are unavailable.
  Live PR/MA/SN templates no longer say “Not sending yet” when enabled.

## Predecessor interfaces and intentional adaptations

Inspected the merged draft, issue, QuickBooks recovery and issued-PDF paths.
Reused their invoice detail DTO, billing/feature/captured-company guards, shared
discount labeling, immutable PDF store and company-qualified reads.

- Existing `invoice_sends` only supported sent/failed. Pending and uncertain
  statuses plus a partial unique index now represent durable send claims; this
  is necessary to follow the estimate reservation/receipt pattern.
- Added nullable `communication_id`; legacy `email_log_id` remains unused.
- Both routing schema copies now include `invoice_email`. The frontend copy also
  receives its previously missing `estimate_email` union member.
- IC7 contract-billing snapshot facts do not yet exist. Contract-name/Payment
  X-of-Y text is omitted when unavailable, never invented. The builder supports
  supplied facts. Completion dates appear only when ticket sources actually
  supply them. Standalone MA/SN without a period get a meaningful title-based
  subject/intro rather than an empty monthly placeholder.
- IC5 follows the existing PR/MA/SN issue/PDF interfaces; it does not change
  financial ownership, payment pulls, issue rules or source billing.

## Migration proof

New guarded migration: `.migration-backup/migrations/0099_invoice_email.sql`.

It adds the communication FK and pending-claim unique index, removes both old
restrictive wording constraint names and both historical send-status names,
and installs newly named `company_email_wording_email_key_v2_check` and
`invoice_sends_status_v2_check`. Both Drizzle declarations match.

- Applied through `pnpm --filter @workspace/scripts run migrate` in Development.
- Real PostgreSQL test replays the older wording migration, then this migration
  three times in an isolated schema, verifies only the widened checks remain,
  and successfully inserts an `invoice_snow` wording row and an uncertain send.
- `pnpm --filter @workspace/scripts run check-schema-drift` passed, including
  required SQL object checks and disposable declaration parity.
- No production DDL was applied.

## Verification and baseline deltas

Baseline source came from a separate `git archive HEAD` linked to installed
dependencies. Nothing was stashed, reset or changed in the working source to
obtain it. Development API workers were stopped for fake-token integration
fixtures, then restarted before browser verification.

| Check | Result |
| --- | --- |
| Original selected API suites, clean source baseline | 289 passed, 6 pre-existing estimate email failures, 295 tests / 15 files |
| Broad final invoice/email regression run | 331 passed, 5 failed, 336 tests / 20 files |
| Remaining broad failures | Four are a subset of the six baseline estimate failures; one historical migration test hit a concurrent DDL deadlock |
| Narrow repeat of the historical migration failure | Passed; 1 selected, 28 skipped |
| Focused final delivery/layout/route/wording checks | **103 passed**, 4 files |
| Wording feature-off/on regression after gating change | **2 passed**, including disabled preview/save/reset and preserved legacy preview |
| Invoice rendered screens | Baseline 36 passed; final **47 passed** |
| Full workspace typecheck | Still fails with **585 pre-existing diagnostics**; identical error-code distribution and no added file/error-code locations |
| Schema/parity check | Passed |
| API build/document runtime smoke | Passed, including two real PDF renders |
| Whitespace validation | `git diff --check` passed |

The existing estimate failures concern revised-thread reservation, failed/
uncertain transport, overlapping-send recovery and hard-copy attribution.
They were not hidden or repaired as unrelated work. The historical migration
deadlock was test-run DDL concurrency, not a migration correctness failure.

Focused checks cover parsing and strict payloads; all PR/MA/SN layouts with and
without discounts (text snapshots plus representative HTML); optional/absent
facts; stored attachment bytes; definitive/uncertain/receipt-failure claim
lifecycles; overlapping attempts; exactly-once thread persistence after provider
identity replacement; resend history; attribution; company/role/flag/body guards;
missing PDF/mirrors/sender; migration reruns and saved new wording; recipient,
preview, failed/sent/list/dialog states and late-response safety.

Local logs/evidence are in ignored `generated-artifacts/ic5/`:
`clean-baseline-api.log`, `clean-baseline-types.log`, `final-api.log`,
`delivery-final.log`, `wording-flag.log`, `migration-retry.log`,
`final-client.log`, `final-types.log`, `migrate.log`, and `schema-drift.log`.
The isolated baseline source archive was removed.

## Browser and screenshots

One signed-in browser pass used a disposable development company, admin,
customer and issued PR-1001, with an actual stored PDF. No mailbox was seeded.

Verified desktop and 390×844 dialog, correct attachment, allowed owner recipient
only, remove/add recipient behavior, subject/note live preview, sandbox, correct
$2,000 gross subtotal / $100 labor discount / $50 discount / $100 tax /
$1,950 Amount due, Dec 25 due date, disabled Send, and the In QuickBooks row
action opening the same dialog. New wording entries were present in Settings.

Threads routes to Communications All in this app. Its screenshot shows
“Nothing here yet” and “No shared mailbox connected”; read-only database checks
before and after confirmed **zero sends and zero communications** for the
fixture. This is not a screenshot of a delivered live message.

Screenshots, stored outside Git in `generated-artifacts/ic5/`:

- `send-dialog-desktop-1280x900.png`
- `send-dialog-desktop-scrolled-totals.png`
- `send-dialog-phone-390x844.png`
- `send-dialog-phone-390x844-preview-amount-due.png`
- `send-dialog-phone-390x844-totals.png`
- `in-quickbooks-send-dialog-desktop.png`
- `threads-empty-desktop.png`

The browser reported no page exceptions. Expected sandbox script-denial messages
and a pre-login 401 were the only console errors. One initial list loading
timeout resolved after waiting. Phone captures show the dialog without horizontal
overflow; desktop capture and iframe DOM confirm all totals. The separate
unauthenticated screenshot helper timed out; signed-in browser captures above
are the feature evidence.

Removed the disposable company/user/customer/invoice, generated stored PDF and
temporary credential file after verification. No real customer data was used.

## Changed-file inventory

- Migration: `.migration-backup/migrations/0099_invoice_email.sql`.
- Shared: `lib/db/src/invoiceEmailContracts.ts`, `invoiceContracts.ts`,
  `emailWordingContracts.ts`, `schema/invoices.ts`, `schema/schema.ts`.
- API routes: `invoices.ts`, `invoices.test.ts`, `emailWording.ts`,
  `emailWording.integration.test.ts`.
- API services: new `invoiceEmail.ts`, `invoiceEmail.integration.test.ts`;
  updated `invoiceReads.ts`, `invoiceQbo.ts`, `gmailReceipt.ts`,
  `mailboxCleanup.ts`.
- Outgoing email: new `invoiceEmail.ts`, `invoiceEmail.test.ts` and snapshot;
  updated `wording.ts`, `wordingAdmin.ts`, `wordingPreview.ts`, `layout.test.ts`.
- CRM: new `components/invoices/SendInvoiceDialog.tsx`; updated
  `InvoiceQbo.tsx`, `InvoiceTable.tsx`, `pages/InvoiceEditor.tsx`,
  `InvoicingHub.tsx`, `EmailWordingPage.tsx`, `InvoiceCenter.rendered.test.tsx`,
  `lib/invoices.ts`, `shared/schema.ts`, and English/Spanish locales.
- Documentation: this report, draft API contract, data-ownership map, and the
  integration-fixture worker isolation lesson/index.

Follow-on suggestions are limited to explicit recovery of ambiguous Gmail
claims and authorized access to the exact historical attachment from Threads.
Neither changes IC6 payment/QuickBooks work.
