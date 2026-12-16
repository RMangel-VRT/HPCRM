# Invoice Center · Slice IC19 (hot fix): no sales tax on invoices

**Date:** December 16, 2026  
**Scope:** Remove the sales tax row and "calculated by QuickBooks" wording from invoice PDFs and invoice emails; version new issued PDFs to `.v2.pdf`; add a one-time admin rebuild endpoint and Invoicing › Setup card to re-make existing issued invoice PDFs without emailing or contacting QuickBooks.

## Changes made

### A. Invoice PDF template (`artifacts/api-server/src/services/documents/invoice.ts` & `fixtures.ts`)
- Removed the `Sales tax` row from the totals block for both draft and issued invoices.
- Draft totals row now displays **Total** (unchanged amount: `preTaxTotalCents ?? subtotalCents`); issued totals row remains **Amount due** (unchanged amount: `balanceCents ?? totalCents ?? preTax`).
- Page 1 key figure box on drafts now displays **Total** with a blank sub-line (removed `"Subtotal before tax"` and `"Sales tax calculated by QuickBooks"`). Issued invoices remain unchanged (`Amount due` · `Due {date}`).
- Preserved `InvoiceDocumentModel.taxCents` in the model for compatibility without rendering it.
- Updated `invoiceFixture` in `artifacts/api-server/src/services/documents/fixtures.ts` to `taxCents: 0`, `totalCents: subtotal`, and `balanceCents: subtotal`.

### B. Invoice email body (`artifacts/api-server/src/services/outgoingEmail/invoiceEmail.ts`)
- Removed the `{ label: "Sales tax", value: ... }` row from the email summary facts block.
- Preserved the `INVOICE_EMAIL_MIRROR_MISSING` guard unchanged.

### C. New issued PDFs (`artifacts/api-server/src/services/invoiceIssuedPdf.ts`)
- Added `export const ISSUED_PDF_TEMPLATE = "v2"`.
- Updated `objectKey` to `invoices/{company}/{number}/r{revision}.v2.pdf`.

### D. One-time admin rebuild (`invoiceIssuedPdf.ts`, `routes/invoices.ts`, `RebuildIssuedPdfsCard.tsx`, `InvoicingHub.tsx`)
- Added `POST /api/invoices/admin/rebuild-issued-pdfs` (body `{ limit?: number }`, default 20, max 25) and `GET /api/invoices/admin/rebuild-issued-pdfs/status` (`{ remaining }`), gated to `accessRole === "admin"` with Invoice Center enabled.
- Rebuilds `issued`, `void`, and `superseded` invoices whose `pdf_object_key` does not end in `.v2.pdf`, oldest `issued_at` first, each in its own `FOR UPDATE` transaction:
  - Uses `coloradoDate(issuedAt)` as the document date (preserving the original issue date).
  - Passes `totalCents` as the amount due so later payments do not turn a re-made PDF into `$0.00 due`.
  - Saves to the new `.v2.pdf` storage key without deleting the old storage object.
  - Updates only `pdf_object_key` (preserving `updated_at`, status, QuickBooks state, and delivery state).
  - Isolates per-invoice errors into `failed` and reports invoices with stored `tax_cents > 0` in `taxNotZero`.
- Added the admin-only **"Remove sales tax from issued invoice PDFs"** card with the **Re-make PDFs** button under **Invoicing › Setup** (`RebuildIssuedPdfsCard.tsx`, mounted in `InvoicingHub.tsx`) with English (`en.ts`) and Spanish (`es.ts`) strings.

## Verification

- `src/services/outgoingEmail/invoiceEmail.test.ts` — 14 passed (updated snapshots)
- `src/services/documents/render.test.ts` — 8 passed
- `src/services/documents/pagination.test.ts` — 17 passed
- `src/services/documents/invoiceProgress.test.ts` — 8 passed (updated one-shot golden SHA-256 hashes; PB3 progress box verified)
- `src/services/invoiceRebuildPdfs.ic19.integration.test.ts` — 1 passed (covers `.v2.pdf` key, `updated_at` preservation, old object readability, Colorado issue date, `totalCents` after partial payment, `taxNotZero`, failure isolation, idempotency, and non-admin 403)
- `src/services/invoiceQbo.integration.test.ts` — 22 passed (verifies new issued PDFs save to `.v2.pdf`)
- `artifacts/highplains-crm/src/pages/InvoiceCenter.rendered.test.tsx` — passed
- TypeScript checks (`tsc --noEmit`) — zero errors in all modified API and CRM files
- Before/after rendered PDF screenshots saved to `generated-artifacts/ic19/{before,after}-{draft,issued}.png`

## Safety confirmation

- **Nothing was published.**
- **Nothing was emailed or sent to QuickBooks.**
- **No production data was modified.** Randy will run the **Re-make PDFs** button under **Invoicing › Setup** in production after publishing.
