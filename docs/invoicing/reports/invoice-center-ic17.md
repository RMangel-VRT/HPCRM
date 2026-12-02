# Invoice Center IC17 — Monthly billing Review & send

## Scope and integrated foundations

Implemented the supplied IC17 brief and review-page mockup in the existing CRM
and API Server. The illustrative mockup's unattached `data.js` was not needed.
Available expanded shared rules end at decision 13; the supplied brief governs
decision 20. Required predecessor behavior was verified in the integrated
monthly-run, customer setup, invoice email, push/recovery and PDF code rather
than assuming an absent IC16 handoff.

No migrations, schema changes, provider queues, billing ownership changes,
renderer-slot increases or publication were made. The existing company/user
gates, captured company header, durable QuickBooks request identities, send
claims and uncertain-delivery protection remain authoritative.

## Acceptance coverage

### Review list and delivery states

- Step 4 is an on-page full-width review workspace, not a confirmation modal.
  It also appears when an earlier partial push has already issued some rows.
- Four tiles show selected Ready count/amount, Sent, Held and the issued month's
  total. Counted All/Ready/Sent/Held filters, customer/number/email search and
  select-visible controls operate without discarding hidden selections.
- The lightweight send-list bulk projection includes **all issued** monthly
  rows, not just unsent rows or the current-revision subset. It includes
  effective recipient ownership, statement preference, delivery state,
  last-sent date, safe blocking state and the last failure. It performs no
  HTML/PDF rendering, object reads or per-invoice detail projection.
- Unsent selectable rows default checked. Statement customers default Held with
  the statement note. Sent, pending, uncertain, revision/void/update-blocked and
  unavailable-PDF/mirror rows cannot be selected. Failed rows retain an inline
  error and safe Retry across reloads.
- Ready filter/count/selected send set agree, including checked retryable failed
  rows. An uncertain result or an unclassified network failure immediately locks
  retry pending a fresh authoritative list.

### Recipients, preview and tests

- `invoiceRecipients` is the shared effective-customer projection for email
  preview, monthly group counts, invoice detail counts, readiness and send-list.
  A nonempty effective CRM billing-email list wins. Only an empty list permits
  QuickBooks cached email fallback. Parent ownership and every cache/customer
  join are company-scoped; invalid legacy entries do not revive a stale fallback.
- Chips support remove, validated Enter-to-add and Escape cancel. Editing reveals
  the checked save choice. Unchecked changes affect only that send.
- Saving uses the existing consolidated customer setup GET/PATCH path and
  `expectedUpdatedAt`, targeting the effective parent when appropriate. The
  existing joined 100-character limit, setup validation and normal customer-push
  queue are retained. Same-owner saves serialize and re-read the version. A
  failed save preserves edits and prevents the requested saved-customer send.
- The approximately 680px responsive drawer loads one real preview on demand:
  subject, preheader, approved sender, edited To chips, attachment, authorized
  PDF bytes and actual sandboxed `srcDoc` HTML. Single-send checks the fresh
  preview as well as the list. Sent rows show their sent date and disable send.
- `POST /api/invoices/:id/send-test` validates 1–5 addresses, uses ordinary
  invoice permission/company checks and the approved Gmail mailbox, and composes
  the same HTML, text and stored PDF with a `[Test] ` subject prefix.
  It records only a `test_sent` event with `{ to }`. It creates no invoice send
  or customer communication and does not mutate invoice delivery state.
- The test popover defaults to the signed-in user's email and uses the drawer's
  invoice or the first selected Ready invoice. Its success toast names the
  invoice number and test recipients.

### Batches, wording and run completion

- Send selected and Push all use four client workers, reporting row results as
  requests finish. Failures do not abort the remaining work. Each batch performs
  one final monthly-run invalidation; the send-list shares that key prefix and
  refetches once, not once per invoice.
- Send progress reports completed-of-total. Both push and send register
  beforeunload and in-app navigation warnings. There is deliberately no promise
  that not-yet-started browser work continues after closing the page. Existing
  accepted requests keep their durable server recovery safeguards. Worker pools
  stop dequeuing after the owning view unmounts. Recipient-save chains recheck
  view/company liveness before setup GET, after GET/before PATCH and before
  sending; independently unmounted review panels have their own liveness guard.
- Unclassified 5xx responses, including a coded `INTERNAL_ERROR`, remain locked
  until an authoritative refresh. Only the explicit definitive
  `INVOICE_EMAIL_FAILED` 5xx code permits immediate retry. This covers a delivered
  invoice whose final response-detail read failed after its receipt committed.
- The existing two-slot document renderer is unchanged; startup verified
  `concurrentRenders: 2`.
- Customer email contract names use season labels plus “contract”, joined with
  “ and ” in HTML and text. Historical trailing ` · ours` / ` · theirs` labels
  are normalized only for this customer-facing projection; stored events and
  CRM display names are not rewritten. The intro and Contract row share this
  normalized value.
- “Not in this run yet” suppresses only a sole `already_billed` exclusion whose
  live claiming invoice is monthly and has this exact period month. Other
  reasons, another month's claims and non-run claims remain visible.
- Completion follows all source groups drafted, every draft issued and all
  selected rows sent. Held rows do not prevent send completion; unsafe local
  locks do. The current step stays highlighted even when complete.
- New interaction/status/error copy is available in English and Spanish.

## Automated evidence

All provider delivery and QuickBooks calls exercised by these tests were mocked.
Database integration fixtures used disposable synthetic companies and were
removed after each suite. The transport fixtures are credential-free,
sync-disabled mailboxes with injected sender capability, so background sync
cannot discover fake connected OAuth credentials.

### Backend — 43 passing checks across four files

```sh
pnpm --filter @workspace/api-server exec vitest run \
  --testTimeout=60000 --hookTimeout=60000 --no-file-parallelism \
  src/services/invoiceMonthly.integration.test.ts \
  src/services/invoiceMonthly.delivery.integration.test.ts \
  src/services/invoiceMonthlyReview.integration.test.ts \
  src/services/invoiceEmail.integration.test.ts
```

The monthly source and delivery suites passed 28 checks. After correcting new
test fixture required fields and replacing the older discoverable fake OAuth
fixture, the email/review suites passed all 14 checks in a targeted rerun. The
email suite then passed ten checks including the added post-delivery
response-projection regression (15 unique email/review checks).
Together these verify:

- CRM/QuickBooks recipient precedence, effective parent and foreign-company
  isolation, including invalid nonempty legacy lists.
- Existing setup writer rejection over 100 joined characters and the normal
  customer-push enqueue after a valid save (queue mocked).
- Exact HTML/text wording without historical ownership tags and unchanged
  stored monthly-source events.
- Test-send route validation, permission/feature/company/sender gates,
  transport failure handling, identical message/PDF content and prohibited
  side-effect isolation.
- All-issued bulk list status/history/statement/error projection without PDF
  reads, and existing durable overlapping/uncertain/receipt-failure send guards.
- A successful Gmail receipt/delivery commit survives a final response-projection
  failure; the subsequent send-list is Sent and blocked, not safe to resend.
- Exact same-run exclusion classification while preserving other exclusions.

### Rendered frontend — 41 passing checks across two files

```sh
pnpm --filter @workspace/highplains-crm exec vitest run \
  --config vitest.config.ts \
  src/pages/MonthlyContractBilling.rendered.test.tsx \
  src/pages/MonthlyContractBilling.send.rendered.test.tsx
```

- English/Spanish A–D review behavior and H exception retention/counts.
- Real customer setup path, parent target, checked save default, inline save
  failure/no-send, and send-only recipient override.
- Drawer content, sandbox, test target/default/success and sent-date disabling.
- **16 selected sends, maximum four in flight, one forced failure: 15 sent and
  one Failed/Retry.** All 16 attempted once, one final run refresh and one
  send-list refresh.
- **Nine pushes, maximum four in flight, one forced failure**, all attempted
  once with its inline error and one final run refresh.
- Beforeunload protection, mixed issued/draft review, retained errors, immediate
  uncertain locking, Ready count/filter agreement and completed step highlight.
- A prior customer-save error disappears when “This invoice only” is chosen;
  successful send-only delivery never claims that the customer's emails saved.
- Deferred push/send requests prove that leaving after the first four accepted
  requests prevents all five queued requests from starting. Deferred setup GET
  and serialized-save PATCH tests prevent later customer writes after unmount.
- An `INTERNAL_ERROR` response keeps Retry/selection disabled while the final
  send-list refresh is pending; the authoritative Sent result never permits a
  duplicate send. Explicit definitive rejection remains retryable.

An old rail assertion assumed Monthly was the sole Runs link, although the
integrated rail already includes Statements. It now checks the intended Monthly
entry without removing the existing Statements entry or changing navigation.

### Types and runtime

- Fresh pre-edit root `pnpm run typecheck`: **575 existing diagnostics**.
- Final root command: **575 diagnostics**, with **0 added and 0 removed** after
  comparing a multiset of file + TypeScript code + message, ignoring shifted
  line/column numbers. Both commands still fail on the unchanged API baseline.
  No unrelated root diagnostics were repaired or hidden.
- Standalone CRM `pnpm --filter @workspace/highplains-crm typecheck`: **183
  diagnostics** in existing files, none in the changed monthly-review, locale or
  new rendered-test files. This command is reported separately because the root
  recursive command stops at the existing API failure. A separate archived HEAD
  source comparison, using the same installed dependencies and built library
  declarations, also produced **183**, with **0 added and 0 removed** by the
  same normalized multiset comparison. No shared-source stash was used.
- OpenAPI code generation and library build passed.
- API and CRM workflows restarted after the implementation batch and both
  started successfully. Existing Browserslist/PostCSS and PostgreSQL SSL-mode
  notices remain; no new startup failure occurred.
- The first completion check found the temporary baseline archive's copied
  `drizzle.config.ts`, not an actual database difference. The archive was removed
  after retaining its comparison logs; no schema/configuration workaround was
  introduced.

Development verification logs are in ignored `generated-artifacts/ic17/`;
this tracked report retains the exact outcomes for the merged task.

## Safe browser verification

One browser pass exercised the authenticated office UI using a synthetic mocked
`/api/auth/me` session and mocked **all** `/api/**` requests. Unknown calls
received local errors rather than being forwarded. It used no actual session
credentials or database fixtures and made no real delivery/provider requests.

Verified at 1440px desktop and 390px narrow width:

- Six issued rows, four live tiles, search by recipient, All/Ready/Held filters,
  statement hold, disabled Sent/uncertain checkboxes and no confirmation modal.
- Invalid-email rejection, Enter addition, Escape cancellation, removal and
  initially checked save choice.
- Forced customer PATCH failure retained edits and caused **zero** invoice-send
  requests. Choosing send-only subsequently sent the edited recipients without
  another customer PATCH.
- Drawer subject/preheader/From/current To/attachment, sandboxed srcdoc, and
  authorized mocked PDF response with the initiating company header.
- Test email defaulted to the synthetic office user's address, returned the
  invoice-number/recipient toast and did not mark the invoice sent.
- Three-item send with one forced failure produced 2 sent / 1 failed; Retry
  succeeded. An already-sent invoice's drawer showed its sent date and disabled
  Send.
- Narrow document width remained 390px: only the table's own wrapper scrolled
  horizontally, while tiles, toolbar and send action remained available.

The pass found one misleading presentation: a prior save error remained on a
Sent row after a send-only override. The final patch scopes the customer-save
alert to the active save choice, retaining its underlying failed-save state
rather than claiming a save succeeded. A dedicated rendered regression proves
the alert clears, the send succeeds, only one failed PATCH occurred and no
“Saved” badge appears. That small display-only correction was confirmed by
rendered tests/types rather than another full browser pass.

The final lifecycle and generic-5xx hardening was verified by deferred-request
rendered regressions and a real-PostgreSQL mocked-transport receipt test, rather
than rerunning the entire browser journey.

Browser screenshot references from this task:

| Evidence | Screenshot |
| --- | --- |
| Full desktop review, counts and filters | `1sqpa2` |
| Recipient chip edit and checked save choice | `on0x2f` |
| Failed save retained inline, no customer send | `nkyyoc` |
| Approximately 680px drawer and sandboxed email | `mbv8f5` |
| Authorized PDF action | `2x3ygq` |
| Completed batch with one failure and Retry | `vwx4dc` |
| 390px responsive list | `eetaxi` |

Expected console entries were the intentionally mocked 500/502 errors and a
blocked-script notice from the sandboxed synthetic srcdoc. No application crash
occurred. Spanish behavior was checked in rendered regressions, not repeated in
the browser. PDF popup bytes/authorization were checked; popup rendering was not
visually inspected. The separate signed-out screenshot attempt timed out and
was not used as evidence for the authenticated page.

## Delivery boundary

No real customer email, real test email or QuickBooks push was performed.
No production data was written and nothing was published.
