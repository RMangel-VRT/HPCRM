# RFP labels, documents and Response due

## Delivered

- English/Spanish navigation, dashboard tiles, board title/loading/empty/error text and prospect subtitle use the supplied RFP wording. Existing keys, routes, board identity and test IDs remain unchanged.
- RFP creation accepts the existing PDF document upload alongside a required calendar-only Response due input. The date goes exclusively to the Received-step `proposal_due_date` answer, not the scheduled-work due date. RFP photos remain disabled.
- RFP and Estimate Request details expose an empty Documents card and admin/office Add document control. Existing document links and legacy estimate-work document viewing remain intact.
- Document grants use a separate signing domain from photos and bind path, session, company, user and expiry. Append validates the complete batch before attachment ACL changes, rejects replacement conflicts, uses the existing ticket transaction/lock, and keeps paths/names aligned across retries and simultaneous additions.
- New workflow defaults say Response due. The startup relabel is DML-only, exact-old-label-only and keyed-RFP-only; customized labels are preserved.

## Verification

Run from the repository root:

```sh
bash artifacts/api-server/scripts/test-rfp-p1.sh
pnpm --filter @workspace/highplains-crm exec vitest run --config vitest.config.ts \
  src/pages/NewTicket.rfp.test.tsx src/pages/NewTicket.preselection.test.tsx \
  src/components/tickets/AddTicketDocuments.test.tsx \
  src/components/tickets/AddTicketPhotos.test.tsx \
  src/pages/TicketDetail.visits.rendered.test.tsx \
  src/components/dashboard/SectionRouter.rendered.test.tsx \
  src/components/BillingAccess.regression.test.tsx
pnpm --filter @workspace/highplains-crm exec vitest run --config vitest.config.ts \
  src/pages/EstimatesBoardPage.rendered.test.tsx
pnpm --filter @workspace/scripts exec tsx src/compare-rfp-typecheck-baseline.ts
```

Results on November 29, 2026:

- **16 server tests passed**, including real create/PATCH request handlers against a newly initialized local PostgreSQL database. Grant rejection, retry, concurrency, durable document preservation, serialized deadline ownership and custom-label-safe relabel reruns passed.
- **112 rendered/client tests passed**, including both languages, sidebar/dashboard labels, creation validation/payload, empty document visibility, existing links, permissions, upload failures and retry.
- The broader Estimates board suite passed **22 of 23** tests, including both new RFP title/board-identity tests. Its unrelated pre-existing failure is `Send's needs-a-price path keeps the dialog open with the confirmation, then sends anyway`: it expects `method: email` but receives `method: hard_copy`. An isolated unchanged HEAD checkout reproduced the identical failure (**21 of 22** baseline tests). Estimate sending was not changed.
- Typecheck comparison: API **853 baseline / 853 current**, CRM **183 baseline / 183 current** diagnostics; **zero added diagnostics**. Existing repository type errors remain.
- Both managed development services restarted successfully. API health, CRM page and Vite transforms of both changed ticket pages returned HTTP 200; no startup failure was observed.
- The preview screenshot timed out. Signed-in screens were verified with rendered tests, not a browser sign-in or end-to-end storage upload.

## Completion validation blocker

The completion code review passed, but the configured
`pnpm --filter @workspace/scripts run check-required-extensions && pnpm --filter @workspace/scripts run check-schema-drift`
did not pass. Required extensions, declared-column drift and required SQL objects passed.
Its nested `check-declaration-parity` found six existing Development objects absent
from the repository declarations:

- `invoice_lines.section_label`
- `tickets.quoted_at`
- `tickets.quoted_by_id`
- `tickets.quoted_price_cents`
- `tickets_quoted_by_id_fkey`
- `tickets_quoted_price_check`

None belong to this RFP change. No schema objects or declarations were changed
to bypass the failure. Completion remains blocked pending a separately approved
reconciliation of those invoice/quote declarations, followed by a validation retry.

## Safety and scope

The request suite refuses non-local or unexpected database identities, clears inherited database settings and stops its disposable PostgreSQL cluster on exit. All test writes were disposable fixtures. Object-storage URL generation and ACL I/O were mocked; no real customer files were uploaded or changed.

No schema/DDL migration, publication, direct production database operation, real-customer test-data change, route/key rename, RFP photo support, action-center redesign or contract lifecycle change was performed. The existing estimate-work creation/viewing contract was retained; new grant-backed append support is restricted to RFP and Estimate Request ticket identities.

Ignored output and full check logs are under `generated-artifacts/`.
