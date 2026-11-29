# Invoice Center IC1: data foundation and draft API

## IC9 extension — issued invoice revisions

- `POST /api/invoices/:id/revise`, `{}`, admin/office only: returns a new draft
  on the same number and QuickBooks ID. Paid invoices return 409 `INVOICE_PAID`
  with “Paid invoices can't be revised. Ask the bookkeeper about a credit.”
  Unpaid/partial invoices are eligible; the editor warns on partial payments.
- Only one draft is allowed per number. The old invoice stays issued while its
  source claims are held by the revision. Both rows record `revision_started`.
  Cancelled attempts consume a revision ordinal, never another sequence number.
- Draft editing/cancellation uses the existing routes. Customer/date cannot
  change on a revision. Cancelling retains the row, restores issued claims and
  records `revision_cancelled` on both rows. Source lines cannot be removed to
  release their issued obligation while the revision is open.
- `POST /:id/push` dispatches revisions to the merged sparse-update owner, never
  create. Revision pushes require admin/office. Stable update attempt identity:
  `inv:{id}:r{revision}:update`; provider IDs longer than 50 characters are
  deterministically hashed with retry identity, without changing that database
  key. One refresh/retry on 5010. Uncertain writes freeze
  editing/cancellation until recovery. Success atomically supersedes the old row,
  issues the new row, freezes snapshots and reconciles source/payment mirrors.
  Recovery loads the existing frozen attempt before paid-state eligibility, so
  payment polling cannot strand an update already accepted remotely.
- Void, drift re-push and sends of the predecessor return `REVISION_IN_PROGRESS`
  until the draft is issued or cancelled. A prior pending/uncertain send or
  remote operation blocks starting a revision.
- Detail includes `revisions`, `revisionChanges` (line counts and pre-tax before/
  after cents) and `revisionSends` (successful sends throughout the number's
  family). Historical revisions remain directly readable; stored PDFs of
  superseded rows use the existing authorized `/:id/pdf/issued` endpoint.
- Lists return the current non-cancelled revision per number, falling back to the
  effective issued predecessor after cancellation. Historical cancelled drafts
  remain in detail history, not as duplicate list rows.
- Revised sends use `invoice_revised` only when the immediate predecessor has a
  successful send, with its latest sent date in Colorado time. Otherwise normal
  source-specific wording is used. QuickBooks DocNumber never includes Rev.

## IC8 extension — job and accepted-estimate drafts

These routes use the existing billing-access, company expectation, no-store and
`invoiceCenter` gates:

- `GET /api/invoices/jobs/waiting` lists eligible Ready-to-invoice jobs without a
  live draft/issued invoice or legacy Invoice ticket. The historical eligible
  Project/Estimate Request Invoicing fallback is also recoverable.
- `POST /api/invoices/jobs/:ticketId/draft` accepts `{}` and returns the existing
  live source invoice or a newly created standalone PR draft. Company scheduling
  and ticket locks serialize retries. Existing legacy Invoice tickets are never
  converted.
- `GET /api/invoices/sources/:kind/:sourceId`, where kind is `ticket` or `estimate`,
  returns real invoice links and pre-tax totals, accepted total and difference.
  Estimate links are restricted to that estimate's source lines.
- `POST /api/invoices/:id/apply-quote` accepts `{}`. It explicitly applies the
  current ticket-owned quote to its source line, recording an event. A ticket
  quote save alone never rewrites an invoice.
- `POST /api/invoices/:id/acknowledge-estimate-total` accepts `{note:string}`.
  A nonblank attributed note acknowledges only the exact currently displayed
  expected/actual pair. Later changes producing another pair block again.

Invoice details may include `sourceJob` (identity, dates/status, quote attribution,
description/comments and quote-change indication) and `acceptedEstimate`.
`ESTIMATE_TOTAL_MISMATCH` is a blocking readiness problem in both details and
lists and contains `expectedCents` and `actualCents`.

Accepted lines carry original extensions rather than recalculating them.
Section labels/order, quantities, units, rates and provenance are frozen copies.
Frozen discounts become amount discounts; a percent is appended to its label.
The governing total is `frozen_total_cents ?? frozen_subtotal_cents`. Extra
reviewer lines remain manual. Source lines cannot be deleted to defeat the
single-live-source claim; cancel the draft to release it.

Ticket PATCH accepts an optional nonnegative integer `quotedPriceCents` or null
only with billing access on eligible invoice-required jobs without accepted
estimate pricing. The server supplies quote author and time. Sourced work
location remains job-owned/read-only until the existing issue claim freezes it.
The normal status response commits before draft creation is attempted; a feeder
failure leaves status intact and the job visible in missing-draft recovery.

`invoiceSourceSync` owns the affected invoice-number, job completion/release and
campaign invoiced/paid mirrors. It resolves both ticket and estimate-line
sources, waits for every live invoice, and uses the shared completion destination
and scheduling gate. Existing legacy Invoice-ticket completion stays separate.

## IC5 extension — issued invoice Gmail delivery

All invoice routes retain billing access, the captured `X-Company-Id` expectation,
company scoping, no-store responses and the company `invoiceCenter` gate.

- `GET /api/invoices/:id/send-preview?subject=...&note=...` accepts optional
  send-local text and returns `{subject,html,text,defaultTo,sender,attachment,
  history,blocked}`. `attachment` contains `filename` and byte `size`; history
  contains send attempts with dates, recipients, subjects, status and actor/
  communication references. `sender` is null when the approved visible shared
  info mailbox is unavailable. `blocked` is null, `INVOICE_EMAIL_IN_PROGRESS`,
  or `INVOICE_EMAIL_DELIVERY_UNCERTAIN`.
- Only `issued` invoices with an existing issued PDF and QuickBooks mirror
  balance/tax/due date can preview or send. Missing PDF returns 409
  `PDF_NOT_READY`; use the existing IC3 `POST /:id/pdf/issued` first.
- `POST /api/invoices/:id/send` accepts `{to:string[],subject?:string,note?:string}`
  and returns the updated `InvoiceDetailDto`. Addresses are validated and
  case-insensitively deduplicated. Defaults are a read-only projection of the
  company-qualified QuickBooks customer-cache email, split at commas/semicolons.
  Neither preview nor send rewrites customer or QuickBooks recipient data.
- The approved sender is the visible, connected, active shared
  `info@highplainsprop.com` mailbox, with Gmail OAuth. No SendGrid fallback.
- A committed hidden Gmail communication and pending `invoice_sends` row reserve
  the RFC Message-ID before transport. Invoice row locks and the partial unique
  pending index block overlapping sends. Acknowledgement uses the shared Gmail
  receipt reconciliation and reveals the original communication, never a second
  thread row. A definitive rejection releases the hidden communication and marks
  the attempt failed; an uncertain result retains the claim and blocks retries.
  Receipt-persistence failure likewise never releases a claim or retries Gmail.
- Acknowledged sends update delivery state and append an attributed `sent` event;
  rejected/uncertain sends append a safe `send_failed` event. Re-sends create a
  new attempt and message. `email_log_id` remains unused; `communication_id` links
  the canonical Gmail communication. Pending/uncertain sends also block voiding,
  and an existing pending void blocks sending.
- List/detail add `lastSentAt` and `lastSentTo` for the current revision. The list
  still uses two queries, including its correlated latest-receipt projection.
- The wording catalog adds `invoice_snow`, `invoice_revised`, and `statement`;
  new keys are hidden and their settings routes return disabled 404 while
  Invoice Center is off. Only PR/MA/SN sending is implemented. Revised invoices,
  statements, reminders, batch sending, and ambiguous-send recovery remain out
  of this slice. Existing wording entries and legacy billing remain unchanged
  with the flag off.

## IC2 extension — current contract

The original IC1 handoff below is historical where this section supersedes it.

- Access is now `canSeeBilling`: admin, office, or the active company's `billing`
  tag. Authentication, no-store, company isolation and captured `X-Company-Id`
  expectations remain unchanged.
- `GET /api/invoices/feature` returns `{enabled}` after access checks but without
  the flag guard. Every other invoice endpoint remains flag-gated.
- Prefixes are MA/SN/PR. Standalone creation defaults to PR; the source chooses
  the prefix, never its lines. `INVOICE_CATEGORIES_BY_PREFIX` is the eligibility
  authority; fees are allowed on every prefix.
- Header PATCH additionally accepts `laborDiscount`, `totalDiscount` using the
  estimate wire schema (percent/dollar decimal strings and optional labels).
  Omitted preserves; null clears. Manual work text uses `workLocationLabel` and
  `workLocationDescription`; empty text falls back to the property address.
- `GET /api/invoices/:id/labor-rates` returns `previewEstimateRates` for the
  company-qualified invoice's customer. A line POST can send `{rateKey}` alone.
  Resolution occurs inside the invoice transaction; the inferred category,
  unit, description, `rateCents`, `resolvedRateCents`, `rateSource` and `termId`
  are captured. `rateKey` with `rateCents` is invalid; unknown or ineligible
  labor keys return 404 `RATE_NOT_FOUND`. Text-only rates remain unpriced.
- Manual lines accept blank descriptions while being composed. Category and
  unit are required unless a labor key is supplied. Edits never rewrite rate
  provenance; resetting means PATCHing the captured `resolvedRateCents`.
- Only `mutateDraft` recomputes persisted money: gross `subtotalCents`,
  `laborDiscountCents`, `totalDiscountCents`, and `preTaxTotalCents`, atomically
  after every mutation. Shared estimate helpers perform exact conversion,
  half-up discounts and largest-remainder allocation. Labor categories receive
  the first discount; the remaining balance receives the total discount.
- Detail adds `propertyAddress`, discount settings/computed values and line
  provenance. Lists include `lineCount`, `unpricedCount`, `pushReadiness` and
  use two batched queries, not one query per invoice.
- `pushReadiness` is `{ready, problems, warnings}`. The original four blockers
  remain; ZERO_TOTAL reads pre-tax total. Warnings are
  `RATE_DIFFERS_FROM_CONTRACT` (line IDs), `LABOR_DISCOUNT_NO_LABOR_LINES` and
  `DISCOUNT_CAPPED`. Warnings never block readiness.
- Draft PDF uses captured pre-tax total, safe named nonzero discount rows and
  manual work text/property fallback. Undiscounted document HTML is unchanged.
  An unavailable renderer returns safe 503 `DOCUMENT_RENDERER_UNAVAILABLE`.
- Migration `0097_invoice_draft_editor.sql` is additive/rerunnable and widens
  prefix checks under new names after removing historical narrow checks.
  Reruns cannot overwrite a subsequently discounted total.

IC2 exposes the hub/editor and admin flag setting. Flag off/loading/error keeps
legacy BillingPage and QuickBooks review unchanged. Push stays disabled; sending,
payments and later-source feeders are not implemented. No existing invoice
tickets or billing endpoints change ownership.

## Shared draft PDF preview

IC4 adds `GET /api/invoices/:id/pdf` under the existing access-before-flag guard.
The response is inline PDF with no-store/nosniff; `download=1` uses attachment.
Revision filenames are `MA-1001.pdf` / `MA-1001-rev1.pdf`. Foreign invoices
remain 404; non-draft invoices return 409 `INVOICE_NOT_DRAFT` until issued-PDF
storage/regeneration is implemented in the owning lifecycle slice.

The read-only repeatable-read resolver projects captured lines and subtotal,
current company-qualified customer/billing details and document settings.
No source-feeder lookups, issue snapshots, events, QBO values or PDF storage
are written. Tax/final payable totals are not represented as final amounts in
drafts: the PDF says **Subtotal before tax**, shows the QuickBooks tax notice,
uses dashes for unpriced lines and clearly marks DRAFT on every page.
See [the shared document contract](../documents/document-kit.md) for rendering, settings,
assets, Chromium setup, future proposal extension constraints and evidence.

## Scope and ownership

IC1 adds invoice document storage and a server-only standalone draft API. No
screens, navigation, translations, mobile changes, QuickBooks calls, source
synchronization, PDFs, mail delivery, payments, monthly creation or revisions.
The attached IC1 brief governs this slice; the broader integration design is
draft context and does not authorize its later slices.

`invoices` and `invoice_number_sequences` own the new document identity, number
and state. `invoice_lines` owns captured billed values; `calculateExtendedCents`
from the existing estimate module is the sole calculated amount writer.
Snapshots are reserved for freezing at issue in IC3. QuickBooks owns tax,
total, balance and payment state; the named `pushInvoice` / `pullPayments`
mirrors are reserved, not populated by IC1. Due date, terms and QBO identity
metadata also remain untouched. Push/send tables are reserved only.

**Existing Invoice tickets and `ticket_links` remain authoritative for existing
billing workflows until IC8.** No legacy readers/writers, pending-invoices,
ticket numbers, auto-creation, Mark invoiced, campaign or snow billing states
are switched or synchronized here.

## Migration and development-only flag

`0060_invoices.sql` creates six guarded, additive tables and indexes. Apply
through `pnpm --filter @workspace/scripts run migrate` in development or the
existing post-merge flow. No historical migration is renamed or modified,
no startup DDL or seeding is introduced, and no production writes or
publication are part of this task.

The flag is company-scoped `settings.feature_flags.invoiceCenter`. Missing rows,
invalid JSON, arrays/null, anything other than the boolean `true`, and read
failures all disable it. No settings UI is added. To enable **only a chosen
development company**, preserve all other flags when manually editing its
existing settings row:

```sql
-- Run only against DEVELOPMENT, binding the intended company ID as $1.
-- Existing feature_flags must be a valid JSON object; inspect/correct it first.
UPDATE settings
SET feature_flags = jsonb_set(feature_flags::jsonb, '{invoiceCenter}', 'true'::jsonb)::text
WHERE company_id = $1;
```

No actual company flag is enabled by installation. Tests use disposable
companies/settings and remove them afterwards.

## Driver-free contracts and JSON

Import constants, helpers, strict request schemas and DTOs through
`@workspace/db/invoice-contracts`. CRM's shared schema re-exports that module
without importing PostgreSQL or relying on the frontend Drizzle stub.
Database table declarations are exported through `@workspace/db`.
JSON DTO timestamps are ISO strings even for direct service callers;
calendar dates remain validated `YYYY-MM-DD` strings.

Create accepts `customerId`, `prefix` (defaults MA), `kind` (required,
`standalone` only), `title`, optional `memo`, `poNumber`, `txnDate`.
PATCH schemas have explicit fields, no defaults, reject empty changes and
unknown fields. State, numbering, source, liveness, snapshots, derived money
and QBO fields cannot be supplied by clients. Null clears optional header
values or line quantity/rate; omission preserves the existing value.

Quantity follows the estimate contract: positive decimal strings or plain
numeric JSON with at most two decimals, no input rounding or exponent strings.
Range is `0.01`–`9999999999.99` (`numeric(12,2)`); reads normalize to two places.
Rates are nonnegative int32 cents. Blank pricing is null, not a silent zero.
Extensions use exact BigInt hundredths and half-up rounding:
`2.5 × 33¢ = 83¢`. Extensions and subtotal must fit `2147483647` cents.
Any overflow rolls back the entire transaction, including line/event changes.

## Authentication and routes

All ten endpoints run `invoiceAccess` before feature-flag evaluation:
authentication, admin/office role, active company, optional `X-Company-Id`
expectation, and `Cache-Control: no-store`. The header never grants access;
it prevents queued requests from crossing an active-company switch.
Flag off returns 404 `{ "error": "INVOICE_CENTER_DISABLED" }`, before parsing
the request. All data reads and writes are company-scoped.

| Method | Path | Input / response |
|---|---|---|
| GET | `/api/invoices` | Strict `status?`, `customerId?`, `prefix?`, `search?`; bare `InvoiceListItemDto[]` |
| POST | `/api/invoices` | Create contract; 201 detail |
| GET | `/api/invoices/:id` | Detail with ordered lines |
| PATCH | `/api/invoices/:id` | `title?`, `memo?`, `poNumber?`, `txnDate?`, `customerId?`; detail |
| POST | `/api/invoices/:id/lines` | `category`, `description`, `unit`, `quantity?`, `rateCents?`; 201 detail |
| PATCH | `/api/invoices/:id/lines/:lineId` | Explicit optional versions of the same five fields; detail |
| DELETE | `/api/invoices/:id/lines/:lineId` | 200 detail |
| POST | `/api/invoices/:id/lines/reorder` | `{lineIds: string[]}`; detail |
| POST | `/api/invoices/:id/cancel` | `{reason}`; detail |
| GET | `/api/invoices/:id/events` | Bare event array, newest creation time first, descending ID tie-break |

Every create/edit/delete/cancel returns the same `InvoiceDetailDto`: invoice
fields, display `number`, current `customerName`, ordered `lines` and informational
`pushReadiness: {ready, problems}`. Problems are `{code:"NO_LINES"}`,
`{code:"UNPRICED_LINE",lineIds}`, `{code:"CUSTOMER_NOT_LINKED"}` and
`{code:"ZERO_TOTAL"}`. IC1 never acts on readiness.

List search is a case-insensitive literal substring of display number/title/
customer name. All statuses are included unless filtered. Lists use one batched
join, ordered updated descending then ID ascending. Lines order by display
order, created time and ID. Detail reads use a repeatable-read snapshot so
concurrent mutations cannot mix header and line versions.

## Transactions, numbers and edits

Creation locks the company-qualified bill-to customer `FOR SHARE`; parent
customers are valid. It atomically allocates the company/prefix counter,
inserts a draft with source summary `Manual` and records `created`.
MA and SN each start at 1001 and grow without padding or truncation.
IrrigoPro's IR prefix is not available in this app.

Despite the specified `next_value` column name, the stored value is the most
recently allocated number: the first INSERT returns 1001, each conflicting
allocation increments and returns once. A failed transaction consumes no
number. Every committed draft keeps its number, including cancelled drafts;
there is no invoice-delete endpoint. Revisions are reserved for later slices.

All existing draft edits acquire the company-qualified invoice `FOR UPDATE`
first, reject non-drafts with 409 `INVOICE_NOT_DRAFT`, and recompute the bounded
subtotal before commit. Customer changes require zero lines; header text edits
do not. Line IDs must belong to that invoice/company. Manual source labels use
the actor's first name (`Added by Casey`). Source-backed lines cannot be edited
through manual CRUD. SN accepts only snow categories; MA accepts all others.
Mismatch is 409 `PREFIX_CATEGORY_MISMATCH`.

Reorders must contain every existing line exactly once. Invalid, duplicated,
missing or foreign IDs fail before ordering writes/events. Cancellation sets
the reason and instant, records its event, and clears every line's liveness
atomically, releasing source claims without deleting invoice numbers.

`setInvoiceStatus(tx, companyId, invoiceId, status)` is the sole internal
existing-row status/liveness writer. It takes the invoice lock, participates
in the caller's transaction, and maintains live lines for draft/issued and
non-live lines for void/cancelled/superseded. IC1 only calls it for cancellation;
there are no other lifecycle endpoints. Later slices must use the same writer
and maintain revision/source constraints in their transactions.

Errors: 400 invalid input, 401/403 auth/role, 404 unavailable records or disabled
flag, 409 company-switch/draft/category/order/customer/source/unique conflicts,
422 amount overflow, generic 500 otherwise. Logging contains only sanitized
codes, never raw errors, bodies or PostgreSQL detail.

## IC3 lifecycle additions

All routes retain the existing session, billing-access, captured-company and
`invoiceCenter` gates. Requests send `X-Company-Id`.

| Route | Input / result |
| --- | --- |
| `POST /api/invoices/:id/push` | `{ acknowledgeWarnings: boolean }`; current `InvoiceDetailDto` |
| `POST /api/invoices/:id/void` | Active admin only, `{ reason: string }` (trimmed, nonempty); current detail |
| `POST /api/invoices/:id/pdf/issued` | Retry missing issued PDF only; current detail |
| `GET /api/invoices/:id/pdf/issued` | Authorized stored PDF bytes, no-store; optional `?download=1` |

Detail readiness adds category linkage (only active bindings), connection,
write flag, initial customer baseline and clean customer state/reviews. Missing
QuickBooks billing email is a warning. The list keeps the original two-query
summary readiness; only detail and the serialized push evaluate authoritative
external readiness. Detail includes optional safe `lastPushError`.

A committed per-revision claim precedes external writes. An uncertain result
leaves a draft but freezes edits and cancellation. Retrying looks up/adopts the
owned QuickBooks invoice; absence is **not** permission to post again.
`QBO_OUTCOME_UNKNOWN` and `PUSH_RECOVERY_REQUIRED` expose this state explicitly.
Foreign numbers produce `DOC_NUMBER_IN_USE`; connection replacement produces
`QBO_COMPANY_CHANGED`. Development writes reject non-sandbox connections with
`QBO_SANDBOX_REQUIRED`, even with both company flags enabled.

Issued PDFs use a company namespace before the requested number/revision
suffix: `invoices/{companyId}/{number}/r{revision}.pdf`. This prevents two
companies' independent `PR-1001` sequences overwriting each other's documents.
Rendering/upload failure never undoes issuance. Generic object routes, upload
grants and ACL registration cannot access this reserved prefix.

## IC6 payment and QuickBooks-change additions

Every endpoint retains session/billing access, `X-Company-Id`, company scoping,
no-store and the `invoiceCenter` flag.

| Route | Input / result |
| --- | --- |
| `GET /api/invoices/payments/status` | `{ lastCheckedAt: string \| null, running: boolean }` |
| `POST /api/invoices/payments/refresh` | `{ force: boolean }`; false starts a stale-only nonblocking pull, true waits for a forced pull; status plus optional `skipped` |
| `POST /api/invoices/:id/repush` | Admin/office only, strict `{}`; current detail |
| `POST /api/invoices/:id/acknowledge-drift` | Admin only, `{ note: string }`, trimmed/nonempty, max 10,000; current detail |

There is no payment-state setter. A strict draft PATCH rejects `paymentState`,
`paidAt`, money mirrors and known/observed remote tokens.

`pullPayments(companyId, staleOnly?)` shares in-flight work, uses the same
company advisory lock as all invoice QuickBooks writes, and skips disconnected
or feature-disabled companies. Issuance provenance must match the connected
realm/environment before a remote ID is eligible. It queries up to 200 IDs at a
time and commits mirrors/events/last-check timing atomically after a connection
identity recheck. OAuth rotation is independently committed.
QuickBooks queries use supported `SELECT * FROM Invoice ... MAXRESULTS 200`;
only ID, sync token, total, balance and due date are projected locally.

Candidate invoices are issued, have a remote ID, and are either non-paid/
non-voided or paid with a local material update/paid observation in the last
30 days. An unchanged pull never updates `updatedAt`, so polling cannot
perpetually renew that window. `paidAt` is the first observation of the current
paid episode: retained across paid polls, cleared on reversal, newly captured
if paid again. Paid list ordering and date display use it.

Payment state follows exact integer cents: zero total/zero balance is
`voided_in_qbo`; positive total/zero balance is `paid`; positive balance below
total is `partial`; equal balance/total is `unpaid`. Invalid/negative amounts,
balance above total, malformed dates, duplicate/unexpected IDs and malformed
query responses abort the pull. Missing records set error and record
`missing_in_qbo`; changed payment state records from/to/amounts.

`qboSyncToken` remains the known token. A different token becomes
`qboObservedSyncToken`, sets drift and records deduplicated `drift_detected`
evidence. Pulls update remote amount/due/payment mirrors, never line/header
composition or the known token. Admin acknowledgement records its note/actor
and observed token without modifying composition or money.

`updateQboInvoice` is the IC6 sparse-update interface for later revisions to
reuse. It requires verified issuance and the existing write/development-sandbox
guards, replaces lines using IC3's builder, targets the original remote ID and
original customer identity, omits `TxnDate`, and never reaches the create path.
A committed operation=`update` claim freezes the body and request ID before
writing. A 5010 permits one read/one retry; its refreshed body and distinct retry
ID commit before that second write too. Ambiguous retries reuse the frozen
request. Pending/uncertain updates block void, acknowledgement and email
reservation. Success installs designated QBO push mirrors, records `repushed`,
and reconciles the known token. Issued PDF bytes remain the original snapshot.
Pending/uncertain voids reciprocally block re-push. Both operations recheck
the conflicting durable claims at reservation and execution boundaries.

The six-hour unref'd scheduler is single-flight and stops with the server.
Opening issued detail or either payment list requests a company pull only
when older than 15 minutes; status polling is read-only and completion
invalidates captured-company/user list/detail/event caches.

Report: `docs/invoicing/reports/invoice-center-ic6.md`.

## Verification evidence

See `docs/invoicing/reports/invoice-center-ic1-verification.md` for the migration, focused/full
test counts, recorded baseline failures, typecheck delta, disposable development
fixture numbers and complete changed-file inventory.
