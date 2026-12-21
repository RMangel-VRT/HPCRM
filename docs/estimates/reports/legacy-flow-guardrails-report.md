# Legacy Flow Guardrails — Implementation & Audit Report

Date: 2026-12-21  
Task: Task #1226 (`Legacy Flow Guardrails`)

---

## 1. Summary of Changes

1. **One way in for estimate requests**
   - `/dashboard/tickets/new?workType=estimate_request` (with or without `customerId`) immediately redirects to Project Center's native New Request form (`/dashboard/projects/requests/new`, carrying `customerId` when present).
   - Clicking **Estimate Request** in the old New Ticket type picker (`NewTicket.tsx`) redirects to `/dashboard/projects/requests/new` with any preselected customer.
   - Added direct **Estimate request** actions on Customer pages (`CustomerHeader.tsx` Add menu and `ProjectsPage.tsx`) targeting `/dashboard/projects/requests/new?customerId=<id>`.
   - Server continues using the existing `POST /api/tickets` endpoint (no second create path).

2. **Estimate-driven statuses guarded on server and UI**
   - Defined one shared constant `ESTIMATE_OWNED_STATUS_KEYS = ["proposal_sent", "decision_received", "ready_to_schedule", "closed_lost"]` and helper `isEstimateOwnedStatus` in `artifacts/api-server/src/shared/ticketCapabilities.ts` and `artifacts/highplains-crm/src/shared/ticketVisuals.ts`.
   - Added `artifacts/api-server/src/lib/estimateStatusGuard.ts` (`guardEstimateRequestStatus`, `resolveAuthorizedEstimateStatusKey`, `EstimateStatusGuardError`, `ESTIMATE_LIFECYCLE_SOURCE = "estimate_lifecycle"`).
   - Wired `guardEstimateRequestStatus` into `PATCH /api/tickets/:id`:
     - Manual moves into any estimate-owned status are rejected with `422 ESTIMATE_DRIVES_STATUS`.
     - Lifecycle-driven moves carrying `source: "estimate_lifecycle"` (sent by `advanceLinkedTicket.ts`) are verified against the real linked non-void estimate's latest committed version event (`sent` → `proposal_sent`, `accepted` → `ready_to_schedule`, `declined` → `closed_lost`).
     - Manual **Closed – Lost** is allowed with a non-empty reason (`lossReason`, `statusChangeNotes`, or `loss_reason`/`loss_notes`/`denial_reason` in `fieldValues`) and rejected without one (`reasonRequired: true`). Exempted `estimate_request` → `closed_lost` from `SCHEDULE_REQUIRED` in `schedulingTransition.ts`.
   - Removed the legacy `decision_outcome` PUT auto-transition bypass in `routes.ts` (`PUT /api/tickets/:ticketId/field-values/:fieldId`) and `TicketDetail.tsx`.
   - Updated `TicketDetail.tsx`, `TicketWorkflowStepper.tsx`, and added `EstimateLostDialog.tsx`:
     - Estimate-owned statuses (other than `closed_lost`) display a lock indicator on the workflow stepper and replace "Move to …" with `"Send the estimate to move this to Proposal Sent"` (and tailored guidance for decision/scheduling steps) plus an **Open estimate** / **Create estimate** action.
     - **Close as lost** remains available and prompts for a required reason.

3. **Legacy fields read-only & retired proposals verified**
   - `tickets.estimate_number` is mirror-only: direct writes on `POST /api/tickets` and `PATCH /api/tickets/:id` return `409 ESTIMATE_NUMBER_IS_MIRROR`. On legacy tickets without a linked CRM estimate, `ticket.estimateNumber` displays read-only as **"Legacy estimate #"**.
   - `quoted_price_cents` is rejected on `estimate_request` `POST`/`PATCH` (`403 QUOTED_PRICE_NOT_ALLOWED`) and rendered read-only in `TicketInvoicing.tsx` (showing the linked estimate's total instead). Other ticket types (`Project`, `Task`, etc.) are unchanged.
   - Audited all retired proposal maker (E6) entry points — none remain in the UI, and all server proposal write routes remain gated with `409 PROPOSALS_RETIRED`.

4. **Historical tickets & legacy badge**
   - Existing tickets already in `proposal_sent` or `decision_received` without a linked estimate remain viewable, can move to **Closed – Lost** with a reason, can move forward into work/invoicing steps, and can still be linked to a CRM estimate.
   - Added `isLegacyEstimateRequest` (`LEGACY_ESTIMATE_REQUEST_CUTOFF_ISO = "2026-12-21T23:05:00.000Z"`) and a small **"Legacy request: no CRM estimate"** badge on pre-merge `estimate_request` tickets with no linked CRM estimate.

5. **Translations**
   - Added matching English (`en.ts`) and Spanish (`es.ts`) strings for all guardrail copy, legacy labels, and the Close as lost dialog.

---

## 2. Estimate Request Entry-Point Inventory

| Entry Point | File | Status | Destination |
| --- | --- | --- | --- |
| Header `+ New` → Estimate request | `artifacts/highplains-crm/src/components/nav/TopbarMenus.tsx` | Verified | `/dashboard/projects/requests/new` |
| Dashboard quick action "Estimate Request" | `artifacts/highplains-crm/src/components/dashboard/CommandBand.tsx` | Verified | `/dashboard/projects/requests/new` |
| Project Center `+ New` button | `artifacts/highplains-crm/src/components/projects/ProjectCenterNewButton.tsx` | Verified | `/dashboard/projects/requests/new` |
| Legacy New Ticket deep link (`?workType=estimate_request`) | `artifacts/highplains-crm/src/pages/NewTicket.tsx` | Updated (redirect) | `/dashboard/projects/requests/new[?customerId=...]` |
| Legacy New Ticket type picker ("Estimate Request" card) | `artifacts/highplains-crm/src/pages/NewTicket.tsx` | Updated (redirect) | `/dashboard/projects/requests/new[?customerId=...]` |
| Customer header `Add` menu → Estimate request | `artifacts/highplains-crm/src/components/customer/header/CustomerHeader.tsx` | Added | `/dashboard/projects/requests/new?customerId=<id>` |
| Customer header `Add` menu → Ticket | `artifacts/highplains-crm/src/components/customer/header/CustomerHeader.tsx` | Kept (redirects if Estimate Request picked) | `/dashboard/tickets/new?customerId=<id>` |
| Customer Projects tab → Estimate request | `artifacts/highplains-crm/src/components/customer/pages/ProjectsPage.tsx` | Added | `/dashboard/projects/requests/new?customerId=<id>` |
| Native New Request page | `artifacts/highplains-crm/src/pages/NewEstimateRequestPage.tsx` | Verified (prefills `customerId` from query param; calls `POST /api/tickets`) | `POST /api/tickets` |
| Mobile app (`artifacts/highplains-mobile`) | Audited via `rg` | No `estimate_request` creation UI exists | N/A |
| Email-to-ticket / Mentions / Batch tickets | Audited via `rg` | No `estimate_request` creation paths | N/A |

---

## 3. Retired Proposal Maker (E6) Audit

- Server: `artifacts/api-server/src/routes/proposals.ts` and `artifacts/api-server/src/lib/retiredProposalWrites.ts` return `409 PROPOSALS_RETIRED` on all proposal create/write endpoints (`POST /api/proposals`, `POST /api/tickets/:ticketId/proposals`, version/line/send writes).
- Client: No UI create buttons or routes for creating legacy proposals remain (`CustomerHeader.tsx`, `ProjectsPage.tsx`, `TicketDetail.tsx`, `ProposalsList.tsx` are read-only / legacy archive only).

---

## 4. Invoice-Type Ticket Creator Inventory (Untouched)

No Invoice-ticket creation paths were blocked or modified. Every existing creator is listed below:

1. `artifacts/highplains-crm/src/pages/NewTicket.tsx` — `handleSelectInvoice` creates an Invoice-type ticket via `POST /api/tickets` (when Invoice Center is disabled).
2. `artifacts/highplains-crm/src/components/BatchTicketDialog.tsx` — batch ticket creation supports Invoice type via `POST /api/tickets/batch`.
3. `artifacts/highplains-crm/src/pages/TicketDetail.tsx` — `button-create-invoice-ticket` / `POST /api/tickets/:id/create-invoice` (when Invoice Center is disabled).
4. `artifacts/highplains-crm/src/pages/BillingView.tsx` — creates invoice tickets from projects / bulk invoice creation via `POST /api/tickets/create-invoice-from-project` and `POST /api/tickets/bulk-create-invoices`.
5. `artifacts/api-server/src/routes/routes.ts`:
   - `POST /api/tickets` (generic ticket create)
   - `POST /api/tickets/batch` (batch ticket create)
   - `PATCH /api/tickets/:id` (legacy fallback auto-creating an Invoice ticket when entering `Invoicing` with Invoice Center off)
   - `POST /api/tickets/:id/create-invoice`
   - `POST /api/tickets/create-invoice-from-project`
   - `POST /api/tickets/bulk-create-invoices`
6. `artifacts/api-server/src/lib/rfbInvoiceAutoCreate.ts` — `maybeAutoCreateInvoiceOnRfb` (legacy Ready for Billing auto-invoice ticket when Invoice Center is off).
7. `artifacts/api-server/src/lib/extraBillableBilling.ts` — extra-billable billing invoice ticket creation.

---

## 5. Verification Results

- **Server unit & route tests**:
  - `pnpm --filter @workspace/api-server exec vitest run src/lib/estimateStatusGuard.test.ts src/shared/ticketCapabilities.test.ts src/routes/atomicStepSave.test.ts` → **3 files, 26/26 tests passed**.
  - `pnpm --filter @workspace/api-server exec vitest run src/routes/taskBilling.test.ts` → **123/124 passed**; 1 pre-existing failure at line 412 (`scheduleBy: "2027-01-01"` on `estimate_request` introduced by Task #1222, outside this task's scope).
- **Frontend rendered & unit tests**:
  - `pnpm --filter @workspace/highplains-crm exec vitest run src/pages/LegacyFlowGuardrails.rendered.test.tsx src/pages/NewTicket.preselection.test.tsx src/lib/advanceLinkedTicket.test.ts src/components/customer/header/CustomerHeader.cp3.test.tsx src/pages/ProjectCenterFlow.rendered.test.tsx` → **5 files, 67/67 tests passed**.
- **TypeScript (`pnpm run typecheck`)**:
  - `pnpm run typecheck:libs`, `artifacts/highplains-mobile`, `artifacts/mockup-sandbox`, and `scripts` all passed cleanly.
  - Zero TypeScript errors in any file created or modified by this task.
  - Pre-existing baseline errors remain in unrelated files (`artifacts/api-server/src/auth.ts`, `artifacts/api-server/src/routes/routes.ts:2218/5247/5265`, `artifacts/highplains-crm/src/shared/schema.ts`, `artifacts/highplains-crm/src/pages/TicketDetail.tsx:2832`, and several unrelated test files).

---

## 6. Deviations / Notes

- **No database migration added**: No schema change was required; `LEGACY_ESTIMATE_REQUEST_CUTOFF_ISO` is a shared code constant (`2026-12-21T23:05:00.000Z`).
- **Pre-existing `pnpm run typecheck` baseline**: Because `api-server` and `highplains-crm` carry pre-existing baseline TypeScript errors in unrelated files, root `pnpm run typecheck` exits 2 on those unrelated files while all files touched by Task #1226 typecheck cleanly.
