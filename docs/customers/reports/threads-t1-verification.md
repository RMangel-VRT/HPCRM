# Threads T1 — customer email conversation buckets

## Result and boundaries

The existing `listConversations` query now computes
`bool_or(type = 'email' AND direction = 'inbound')` once per authorized grouped
thread. Page selection and counts both use these predicates:

| Filter | Predicate |
| --- | --- |
| `all` | Contains an inbound email |
| `needs_reply` | Contains an inbound email and the latest message is inbound |
| `sent` | Contains no inbound email |

All and Sent are disjoint and exhaustive. Replying to a CRM-originated email
moves that same thread from Sent to All and Needs reply on the next load.
A later staff answer leaves it in All but removes it from Needs reply.
Legacy non-email records, including inbound texts, remain reachable in Sent.

No second query, client-side bucket filtering, endpoint, response field,
schema declaration, migration file, OpenAPI change or generated-client change
was added. The projected flag is internal to the query, not a response field.
Authorization still runs before grouping. Company/customer/mailbox boundaries,
thread keys, full-thread search, chronological tie-breaking, pagination,
oldest-thread selection, mailbox metadata and Unsorted handling are unchanged.

The customer section and customer dialog already pass `customerId` to the same
workspace/list API and use its returned counts and items directly. They require
no changes. Dashboard `inboxSummary` still calls this same list function with
`needs_reply`, page 1 and `oldest`, and reads `counts.needs_reply`.

Only the two `emptyListBody` translations changed:

* English: “Threads appear here when a customer emails us.”
* Spanish: “Las conversaciones aparecen aquí cuando un cliente nos escribe por correo.”

Filter keys and labels, including “Sent by us” / “Enviadas por nosotros”, are
unchanged. Read-conversation behavior, reply target selection, reply transport,
ConversationPane, Compose, LogCommunicationForm, the customer/general
communications endpoints, Contract Center and property-tab retirement were not
modified. No real messages were sent, real customer/provider records cleaned up,
or publishing performed. Database writes during verification were existing
synthetic test fixtures and their cleanup; the conversation suite uses
transaction-local temporary tables. The unchanged invoice suite also exercises
existing migration SQL inside its disposable test schema.

## Updated expectations and coverage

The existing large conversation fixture now expects
`{ all: 3, needs_reply: 3, sent: 51, unsorted: 1 }`, replacing
`{ all: 54, needs_reply: 3, sent: 52, unsorted: 1 }`.
Its replied estimate is no longer in Sent, while all 51 standalone notes are.
All's second page is empty; SQL paging is still exercised through Sent's
50-item first page and one-item second page. The other-customer counts remain
`{ all: 1, needs_reply: 1, sent: 0, unsorted: 0 }`.

Search now explicitly matches text in the original outbound message and retains
the complete four-message thread in All, with matching counts and no Sent row.
The subjectless legacy-row test lists it under Sent and still opens its detail.

The new focused database case verifies:

* Outbound-only email starts in Sent even when inbound emails with the same
  provider thread ID exist for another customer or inaccessible mailbox.
* An inbound email moves the original key into All and Needs reply.
* An outbound answer preserves All membership without Needs reply membership.
* A subjectless note and an inbound text stay in Sent.
* Every filter's count equals its list length, independently for company-wide
  and customer-scoped requests; Needs reply is a subset of All.
* All and Sent have no intersection and their union/counts equal the known
  authorized thread population.
* Personal, inactive and foreign mailboxes, other customers, draft messages and
  deleted messages cannot reclassify the original thread.

The existing conversation test retains mailbox/customer/company isolation,
read/reply behavior, routing, aliases and reply transport coverage. Its transport
is injected; estimate and invoice transports are mocked/injected as before.

## Verification

Full logs and the isolated unchanged-source checkout were captured under ignored
`generated-artifacts/threads-t1/`. The temporary source checkout is removed after
comparison; its logs and `typecheck-comparison.json` remain.

```sh
pnpm --filter @workspace/api-server exec vitest run \
  src/services/conversations.integration.test.ts \
  src/services/estimateEmail.integration.test.ts \
  src/services/invoiceEmail.integration.test.ts \
  src/routes/dashboardSections.test.ts \
  --maxWorkers=1 --no-file-parallelism
pnpm run typecheck
pnpm --filter @workspace/highplains-crm run typecheck
```

| Check | Result |
| --- | --- |
| Conversation integration and dashboard summary suites | **28/28 passed**, including the new and updated conversation tests |
| Initial full targeted run | **42/50 passed**; 2 estimate and 6 invoice failures; one invoice unhandled rejection |
| Unchanged-checkout estimate email suite | **8/13 passed**; mailbox-availability failures, overlap timeout and subsequent hard-copy failure |
| Unchanged-checkout invoice email suite | **8/9 passed**; 5-second send/history test timeout |
| Final email-only recheck | **17/22 passed**; 4 estimate and 1 invoice failures, all also present in the unchanged-checkout runs |
| Root `pnpm run typecheck`, unchanged checkout | Exit 2, **576 existing API diagnostics** |
| Root `pnpm run typecheck`, final source | Exit 2, **576 diagnostics**, zero new diagnostic locations/codes |
| Separate CRM typecheck, unchanged checkout / final source | Exit 2 / exit 2, **183 / 183 diagnostics**, zero new diagnostics |
| Composite library declaration builds | Passed in both root runs |
| Exact translations and unchanged filter-label comparison | Passed |
| `git diff --check` | Passed |

**The root typecheck does not pass.** The recursive command stops at the
existing API failure, so the changed CRM artifact was also checked separately.
Existing API failures include missing returns in auth/routes, test typing
problems, missing shared modules and frontend schema-stub diagnostics imported
by API tests. No unrelated TypeScript cleanup was attempted.
Diagnostic file/line/column/code sets are identical before and after. Twelve API
messages differ only in source-versus-declaration import display paths or
equivalent inferred property/union ordering; the separate CRM messages are
identical.

The API workflow was stopped before database integration checks to avoid local
mailbox sync workers discovering synthetic connected mailboxes. The unchanged
checkout also reproduced email-suite failures with that workflow stopped.
The email suites therefore cannot be reported as green, and production sender
authorization was not relaxed to accommodate their unstable fixtures.

The final email-only recheck used the same artifact-local launcher, one worker
and no file parallelism, after the typechecks finished. Its failures were:

* Estimate Gmail rejection handling: 403 instead of the expected 502.
* Estimate uncertain-delivery handling: 403 instead of the expected 502.
* Estimate overlapping-send recovery: 30-second timeout.
* Estimate hard-copy mark-only send: missing version after the preceding
  overlap test left its injected lifecycle failure unconsumed.
* Invoice preview/send/history test: 5-second timeout.

See `targeted-tests.log`, `estimate-baseline.log`, `invoice-baseline.log` and
`email-recheck.log` for the exact outputs. These unrelated failures remain
explicit verification limitations, not passing tests.

The estimate/invoice list assertions still correctly use Sent: these tests list
outbound-only mail, including two outbound estimate revisions without a customer
reply. They required no bucket-expectation changes.

After fixture cleanup, the API and CRM workflows were restarted. The API
rebuilt successfully and reached “Server listening”; Vite started successfully
without transformation errors. Preview screenshot capture timed out, so no
visual or signed-in browser verification is claimed. Query/integration checks
are the governing verification for this slice; no browser tester was launched.

## Completion validation exception

The completion code review passed. The initial completion attempt was blocked.
The configured command
`pnpm --filter @workspace/scripts run check-required-extensions && pnpm --filter @workspace/scripts run check-schema-drift`
failed in `check-declaration-parity`. Required extensions, the initial column
drift check and required SQL objects passed.

Development contains six invoice catalog objects absent from this checkout's
declarations: `fuel_surcharge_cents`, `fuel_surcharge_kind`,
`fuel_surcharge_label`, `fuel_surcharge_value`,
`invoices_fuel_surcharge_amount_check` and `invoices_fuel_surcharge_check`.
These correspond to the parallel Invoice Center fuel-surcharge work, not Threads.
No database objects were dropped or declarations copied.

The owner subsequently approved merging without rechecking those six known
fuel-surcharge differences. Completion uses that explicit, task-only validation
exception and retains the earlier command results above; it does not claim a
passing schema check. The normal validation command and database remain
unchanged. This approval is not a standing exception for other schema changes.
