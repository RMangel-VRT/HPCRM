# Invoice Center Slice IC18 — Photos on Any Invoice — Verification Report

**Date:** December 14, 2026
**Publishing status:** Nothing was published. No production database writes were performed. All schema changes were applied only to the Development database (`$DATABASE_URL`).

## Summary of Deliverables

1. **Schema migration & contracts**
   - Added `.migration-backup/migrations/0125_invoice_photos.sql` creating `invoice_photos` with cascading FKs, unique `(invoice_id, source_type, source_ref)`, and partial unique index `invoice_photos_one_memo_per_invoice_idx` enforcing at most one `placement = 'memo'` row per invoice.
   - Applied `0125_invoice_photos.sql` twice against Development (idempotent) and verified via `pnpm --filter @workspace/scripts run check-schema-drift` (schema drift, required SQL objects, and declaration parity all green).
   - Added `invoicePhotos` to `lib/db/src/schema/invoices.ts`, photo contracts/DTOs to `lib/db/src/invoiceContracts.ts` (mirrored via `artifacts/highplains-crm/src/shared/schema.ts`), and `photoCount` on `InvoiceSendPreviewDto.attachment` in `lib/db/src/invoiceEmailContracts.ts`.
   - Added `INVOICE_PHOTO_PREFIX = "invoice-photos/"` and `allowInvoicePhoto` guard to `artifacts/api-server/src/objectStorage.ts`.

2. **Shared photo intake (server & UI — reused by SB5)**
   - Added `artifacts/api-server/src/services/imageNormalize.ts`: byte-level format sniffing (JPEG, PNG, HEIC/HEIF, WebP, AVIF, GIF, TIFF, BMP), HEIC decoding via `heic-convert`, pure-JS BMP fallback, EXIF `takenAt` extraction, upright rotation, ≤ 1600 px screen JPEG / ≤ 900 px wide PDF JPEG output, EXIF/GPS stripping, 25 MB limit, and 415 `ImageNormalizeError` with the exact required message.
   - Added `artifacts/highplains-crm/src/components/photos/PhotoDropZone.tsx`: dashed drop zone, `<input type="file" accept="image/*,.heic,.heif">` with no `capture` attribute, single/multiple modes, per-file progress bar, and per-file error feedback while other files continue.

3. **Unified source reader & invoice photo API**
   - Added `artifacts/api-server/src/services/invoicePhotoStorage.ts` and `artifacts/api-server/src/services/invoicePhotos.ts` reading `upload`, `ticket_photo`, `campaign_item_photo`, and `snow_storm_photo` (SB5-ready via `to_regclass` + `InvoicePhotoDeps` seam) through each source's own reader.
   - Added draft-only `/api/invoices/:id/photos` routes in `artifacts/api-server/src/routes/invoices.ts` (list + available sources, signed upload grant + register, source-scoped attach, caption/placement/order patch, reorder, upload-only delete, and `invoice_events` logging).
   - Updated `reviseInvoice` in `artifacts/api-server/src/services/invoices.ts` to copy photo links to revision drafts (and preserve shared upload objects while any revision still references them).
   - Updated `previewInvoiceEmail` in `artifacts/api-server/src/services/invoiceEmail.ts` to report `attachment.photoCount`.

4. **Frontend UI & translations**
   - Added `artifacts/highplains-crm/src/components/invoices/InvoicePhotosCard.tsx` and wired it into `InvoiceEditor.tsx` (editable on drafts, read-only on issued invoices).
   - Added optional `"Add photos from this job (n)"` picker to `TicketInvoiceGuidedCard.tsx`.
   - Updated `SendInvoiceDialog.tsx` to display the photo count next to the PDF attachment filename.
   - Added English and Spanish translations in `artifacts/highplains-crm/src/i18n/locales/en.ts` and `es.ts`.

5. **Shared PDF photo fragment & invoice layout**
   - Extracted `documentPhotosFragment` and `documentPhotoPagesCss` into `artifacts/api-server/src/services/documents/photoPages.ts` and updated `estimateExhibits.ts` to reuse it without changing estimate PDFs.
   - Updated `documents/invoice.ts`, `invoicePdf.ts`, and `invoiceIssuedPdf.ts` to render the two-column page-1 memo box (2.2 in × max 1.7 in photo with caption) and two-per-page trailing Photos pages, keeping non-photo invoices unchanged and issued PDFs frozen.

## Verification Results

- **`imageNormalize.test.ts` (with committed fixtures in `src/services/__fixtures__/images/`):** 15/15 passed (HEIC, HEIC-as-JPG, PNG, WebP, AVIF, GIF, TIFF, BMP, EXIF orientation + `takenAt` + GPS stripping, ≤ 1600 px screen / ≤ 900 px PDF sizing, > 25 MB, PDF, text, and corrupt JPEG returning 415).
- **`PhotoDropZone.rendered.test.tsx`:** 5/5 passed (drag-and-drop, click-to-pick, `accept="image/*,.heic,.heif"` with no `capture` attribute, refused file error while others finish, single vs multiple mode).
- **`invoicePhotos.integration.test.ts`:** 5/5 passed (object-access `allowInvoicePhoto` enforcement, field role 403 / issued 409, HEIC upload + source-scoped attach across ticket/campaign/snow storm + single-memo placement + upload-only delete + events, real Chromium PDF render with memo photo + two-per-page Photos pages + ≤ 900 px embedded images + missing-source warning + frozen issued PDF + revision link copying).
- **Existing regression suites:**
  - All 25 API IC, TJ, SB, and estimate photo test suites passed (including `estimateExhibits.test.ts`, `estimateExhibits.integration.test.ts`, `estimatePdf.test.ts`, `invoiceRevisions.integration.test.ts`, `invoiceEmail.integration.test.ts`, `invoiceEditor.integration.test.ts`, `invoiceTicketWork.integration.test.ts`, `invoices.integration.test.ts`, `snowSB1..4b.integration.test.ts`).
  - CRM suites: `TicketInvoiceGuidedCard.rendered.test.tsx`, `InvoiceCounts.rendered.test.tsx`, `AddTicketPhotos.test.tsx`, `InvoiceCenter.rendered.test.tsx`, `InvoiceIC12.rendered.test.tsx`, `InvoiceIC8.rendered.test.tsx`, `TicketDetail.tj1.rendered.test.tsx`, `snowSB1.rendered.test.tsx`, `snowSB2.rendered.test.tsx` all passed. (`snowSB3.rendered.test.tsx` has a pre-existing failure and TS error unrelated to IC18.)
- **Typecheck (`pnpm run typecheck`):** Zero errors in any IC18 new or modified files across `lib/db`, `artifacts/api-server`, and `artifacts/highplains-crm`. (Pre-existing baseline errors in unrelated files remain unchanged.)
- **Schema drift (`pnpm --filter @workspace/scripts run check-schema-drift`):** Passed all 3 checks (Drizzle sync, required SQL objects, declaration parity).
- **Workflows:** Restarted `artifacts/api-server: API Server` and `artifacts/highplains-crm: web`; verified login screen loads cleanly with zero runtime JS errors (signed-in invoice editor UI was verified via rendered tests and API/PDF integration tests rather than a signed-in browser screenshot).
