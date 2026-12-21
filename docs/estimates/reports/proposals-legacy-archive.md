# Proposals → Legacy Archive — Verification Report

**Date:** December 21, 2026  
**Scope:** Complete removal of the proposal system from active CRM workflows, preserving the 114 existing proposal records as a read-only Legacy proposals archive visible only on the owning customer's Legacy proposals view.  
**Schema migration:** None. No `DROP` or `ALTER` on `proposals`, `proposal_versions`, `proposal_files`, or any column.

---

## 1. Inventory of removed proposal entry points & frozen routes

### Removed UI entry points
- **Tools page (`ToolsPage.tsx`):** Removed the `card-old-proposals` ("Old proposals") card and `/dashboard/tools/proposals` link.
- **Topbar menu (`TopbarMenus.tsx` / locales):** Confirmed no Proposal Maker item; updated `topbar.crewWorksheetsHint` from "Usually made from a proposal" to "Usually made from an estimate".
- **Standalone proposal pages:** Removed `ProposalMaker.tsx`, `ProposalDraft.tsx`, and `ProposalVersion.tsx`. Replaced `/dashboard/tools/proposals`, `/dashboard/tools/proposals/:id`, and `/dashboard/tools/proposals/:id/versions/:versionId` in `App.tsx` with `LegacyProposalRedirect`, which redirects owned IDs to `/dashboard/customers/:customerId?tab=projects&view=past-proposals&proposal=:id` and unknown/foreign/bare URLs to `/dashboard/customers`.
- **Ticket Detail (`TicketDetail.tsx`):** Removed the `/api/tickets/:id/proposals` query, its status-update invalidation, and the linked proposals list card. Tickets no longer display proposal references.
- **Customer Legacy proposals view (`ProjectsPage.tsx`):** Removed the "Browse all old proposals" link to `/dashboard/tools/proposals` and replaced row links with the read-only `LegacyProposalModal`. Linked ticket is displayed as plain text.
- **Crew Worksheet Draft (`CrewWorksheetDraft.tsx`):** Preserved the read-only stored proposal snapshot text (`sourceProposalNumber` / `sourceProposalTitle` / `scopeOfWork`) and removed the "View" button that navigated to `/dashboard/tools/proposals/:id`.
- **Other UI wording:** Updated `PlantLibrary.tsx` ("Add … to Estimate"), `BatchTicketDialog.tsx`, `QuickAddToDo.tsx`, and English/Spanish locale strings (`en.ts` / `es.ts`) for Estimate Request stages and guardrails.
- **Estimate Builder, Project Center, Search, Dashboards, Mobile:** Verified zero proposal entry points or links remain.

### Frozen server write routes (`409 PROPOSALS_RETIRED`)
All proposal write endpoints stay registered and return `409 { error: "PROPOSALS_RETIRED", ... }` after authentication, role, and company-scope checks:
- `POST /api/proposals`
- `PATCH /api/proposals/:id`
- `DELETE /api/proposals/:id` *(newly frozen; former delete handler removed from `routes.ts`)*
- `POST /api/proposals/:id/files/upload-url`, `/files`, `/files/reorder`, `/files/bulk-delete`
- `PATCH /api/proposals/:id/files/:fileId`, `DELETE /api/proposals/:id/files/:fileId`
- `POST /api/proposals/:id/plant-items`, `/plant-items/reorder`
- `PATCH /api/proposals/:id/plant-items/:itemId`, `DELETE /api/proposals/:id/plant-items/:itemId`
- `POST /api/proposals/:id/finalize`
- `POST /api/proposals/:id/crew-worksheets`
- `POST /api/crew-worksheets/from-proposal/:proposalId`

### Read-only archive endpoints
- `GET /api/proposals/:id/pdf` now serves only stored final version PDFs or stored uploaded PDF attachments with `Content-Security-Policy: sandbox`, `X-Content-Type-Options: nosniff`, and `Cache-Control: private, no-store`. Live proposal PDF generation (`renderDraft` / `generateProposalPdf`) is never invoked; proposals with no stored PDF return `404`.
- `GET /api/proposals/:id/versions/:versionId/download` streams stored version PDF bytes with sandbox and `no-store` headers.
- `GET /api/proposals/:id/files/:fileId/download` *(new)* streams stored attachment bytes through an authenticated, company-scoped GET with sandbox and `no-store` headers.
- `getProposalsByCustomer` and `getProposalById` include `ticketTitle` via a company-scoped left join to `tickets` so the Legacy proposals table displays the linked ticket as plain text.

---

## 2. Read-only Legacy proposals archive & modal

- **Customer page (`ProjectsPage.tsx`):** Tab renamed to **Legacy proposals** (`Propuestas heredadas` in Spanish) with the note: *"Proposals were retired in Dec 2026. Estimates now include photos, plant tables and acceptance."*
- **Columns:** Title, Date, Proposal #, Status, Linked ticket (plain text).
- **Modal (`LegacyProposalModal.tsx`):**
  - Header shows "Legacy proposal", title, proposal number, customer, date, status, and linked ticket (when present).
  - Body embeds `PdfPixelPreview` (PDF.js canvas pixels over the authorized sandboxed route) when a stored final PDF or uploaded PDF exists; otherwise shows authenticated image previews (if present) and read-only text fields (`scopeOfWork`, `plantItems`).
  - Actions show only **Download PDF** (when a stored PDF exists) and **Download files** for each attachment. No edit, finalize, link, worksheet, or delete controls exist.

---

## 3. Estimate-request workflow display-name rename

- Seeded Estimate Request statuses renamed (display names and descriptions only; `status_key` values `proposal_draft` and `proposal_sent` unchanged):
  - **"Create Proposal" → "Estimate draft"** (`status_key: proposal_draft`)
  - **"Proposal Sent" → "Estimate sent"** (`status_key: proposal_sent`)
- Updated `estimateRequestStatuses`, `fieldDefinitions` (`Date Estimate Sent`, keeping `fieldKey: proposal_sent_date`), `fixProjectDisplayOrders`, `migrateEstimateSentToProposalWorkflow`, `backfillStatusActionTypes`, `STATUS_KEY_BACKFILL`, and `isSeededStatus` fallbacks.
- Added idempotent DML-only boot helper `renameEstimateRequestProposalStatusLabels()` in `routes.ts` (called in `registerRoutes()` after `backfillTicketTypeCapabilities()`) so existing seeded rows rename cleanly on startup without touching custom names or `status_key`s.

---

## 4. Verification results

- **Read-only production proposal count (no customer data):**
  - Total proposals: **114**
  - Distinct customers: **34**
  - Linked to tickets: **75**
- **Schema & Publish safety:** `pnpm --filter @workspace/scripts run check-schema-drift` passed (`Schema is in sync with Drizzle declarations`, required SQL objects present, disposable declarations match Development logical catalog). Zero `DROP` or `ALTER` proposed.
- **API tests (`artifacts/api-server`):** 4 files, **136/136 passed** (`proposalEstimates.integration.test.ts`, `estimateTicketLink.integration.test.ts`, `estimateStatusGuard.test.ts`, `estimatesBoard.test.ts`).
- **CRM tests (`artifacts/highplains-crm`):** 6 files, **131/131 passed** (`ProposalDraft.rendered.test.tsx`, `CustomerDetail.pc5.rendered.test.tsx`, `routes.regression.test.tsx`, `LegacyFlowGuardrails.rendered.test.tsx`, `EstimateBuilder.lifecycle.rendered.test.tsx`, `advanceLinkedTicket.test.ts`).
- **Typecheck delta:** **0 new errors** across all touched files (`typecheck:libs`, `highplains-mobile`, `mockup-sandbox`, and `scripts` pass cleanly; pre-existing errors in untouched files such as `api-server/src/auth.ts` and `highplains-crm/src/shared/schema.ts` Drizzle stub lines are unchanged).
- **Server boot:** `artifacts/api-server: API Server` built (`dist/index.mjs`) and booted cleanly with `Estimate-request proposal status rename complete`.
- **Docs updated:** `docs/documents/document-design-system.md`, `docs/estimates/proposal-shared-template.md`, `docs/estimates/proposal-estimate-integration.md`, `docs/estimates/estimate-builder-pdf.md`.
