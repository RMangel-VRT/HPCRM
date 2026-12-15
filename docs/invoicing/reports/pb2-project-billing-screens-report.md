# Progress Billing · Slice PB2 Verification Report

**Date:** December 15, 2026  
**Scope:** Project billing screens, dialogs, invoice page box, Invoice Center views, and English/Spanish translations built on top of PB1's ledger.

## Summary of Changes

1. **Projects-in-progress endpoint & list badge enrichment (no new tables)**
   - Added `GET /api/invoices/projects-in-progress` (`?includeFinished=true` optional) backed by PB1's `projectLedger`, returning active (and optionally finished) progress-billed estimates sorted by `leftToBillCents` descending.
   - Added `paidAt` and `pdfObjectKey` to `ProjectLedgerInvoiceDto` and enriched `listInvoices` with `progressBadge` (`stage`, `progressNumber`, `estimateId`, `estimateNumber`, `ticketId`) for project invoices.

2. **Shared Project billing panel (`ProjectBillingPanel.tsx`)**
   - Mounted on both `TicketDetail.tsx` (Overview, above existing invoice cards when an accepted estimate exists) and `EstimateBuilder.tsx` (accepted version only; hidden on draft, sent, and declined versions), gated to admin, office, and `canSeeBilling` users.
   - Implements the five after-discount tiles, stacked progress bar with legend, display mode switch (`$`, `% of line`, `Done to date`), action buttons, sticky-header/first-column scrollable ledger table with PDF preview dialog and open links, removed/extra/over-billed rows, Estimate discount & Total rows, and bottom status bar.

3. **Three billing dialogs (`BillDepositDialog.tsx`, `BillWorkDialog.tsx`)**
   - **Bill a deposit:** percent input (default 25%), live by-section and net-after-discount preview, amber warning when earlier invoices exist, and draft create/update.
   - **Bill work completed & Bill everything remaining:** opens on open lines only with fully billed lines tucked behind a green checkmark box (`Show them` / `All lines` reveal them read-only), four after-discount tiles, three-part progress bars per line, quantity vs. percent done-to-date inputs clamped at the recorded floor, section and line "Mark 100% done" actions, inline 409 error display, and server-ledger refresh after save.

4. **Invoice page box & Invoice Center views**
   - Added `ProjectBillingInvoiceBox.tsx` above lines on `InvoiceEditor.tsx` with estimate/ticket links, mini progress bar, `Open project billing` and `Bill next` buttons, clickable invoice sequence chips, and updated `SourceJobCard` wording ("Stays open until every estimate line is billed and sent.").
   - Added clickable `Deposit · EST-####` / `Progress n · EST-####` tags to `InvoiceTable.tsx` linking to the ticket's `#project-billing` panel.
   - Added `Projects in progress` to `InvoicingRail.tsx` (after `Paid`) and `ProjectsInProgressPage.tsx` at `/dashboard/invoicing/projects` with a `Show finished` toggle.
   - Added all English (`en.ts`) and Spanish (`es.ts`) translations.

## Verification

- **PB2 rendered tests (`ProjectBilling.pb2.rendered.test.tsx`, EST-1042 sample):** 10/10 passed.
- **Invoice Center rendered tests (`InvoiceCenter`, `InvoiceIC8`, `TicketInvoiceGuidedCard`, `InvoiceCounts`):** 95/95 passed.
- **Estimate Builder & Ticket Detail rendered tests (`EstimateBuilder`, `EstimateBuilder.lifecycle`, `TicketDetail.tj1`, `TicketDetail.visits`):** 190/190 passed.
- **PB1 backend integration tests (`projectBilling.integration.test.ts`):** 6/6 passed.
- **Typecheck:** Zero TypeScript errors across all new and modified files in `lib/db`, `artifacts/api-server`, and `artifacts/highplains-crm` (pre-existing errors in unrelated legacy files remain untouched).
- **Workflows:** Both `artifacts/api-server: API Server` and `artifacts/highplains-crm: web` restarted and booted cleanly. Signed-in UI screens were verified via rendered tests and API integration tests rather than an authenticated browser session.

## Publish / Production Confirmation

- **Nothing was published.** No deployment was triggered and no production database writes were performed.
