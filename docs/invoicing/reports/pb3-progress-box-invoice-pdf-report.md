# Progress Billing PB3 — Verification Report

**Slice:** PB3 (Progress Box and Line Wording on the Invoice PDF)  
**Date:** December 15, 2026  
**Published:** **No — nothing was published or written to production.**

---

## Summary of Changes

1. **Invoice PDF Progress Model (`artifacts/api-server/src/services/invoicePdf.ts`)**
   - Added `InvoiceDocumentProgress` (`stage`, `estimateLabel`, `projectTitle`, `stageLabel`, `estimateTotalCents`, `previouslyBilledCents`, `previousNumbers`, `thisInvoiceCents`, `remainingAfterCents`, `estimateLaborDiscountCents`, `estimateTotalDiscountCents`) and per-line `progress` detail on `InvoiceDocumentModel`.
   - Implemented `loadInvoiceProgressLedger(tx, companyId, detail)` backed by PB1's `projectLedger`, wired into both `renderInvoicePdf` (draft previews) and `ensureIssuedInvoicePdf` (`artifacts/api-server/src/services/invoiceIssuedPdf.ts`) so issued PDFs freeze their progress box into object storage.
   - Enforced strict **"as of this invoice"** filtering: only live issued invoices dated before the invoice (tie-breaking by prefix and numeric invoice sequence) are counted in `previouslyBilledCents`, `previousNumbers`, and per-line `previously billed`, excluding drafts, later bills, and voided bills.
   - Formatted stage labels (`Deposit – {pct} of the accepted estimate`, `Progress n – work completed through {date}`, `Final – work completed through {date}`) and per-line details (`Deposit: {pct} of this line` or `Done to date: {qty of total unit | pct} · previously billed {$x}`), leaving manual `"Extra (not on estimate)"` lines without progress details and keeping `amountCents` authoritative.

2. **Invoice PDF Template (`artifacts/api-server/src/services/documents/invoice.ts`)**
   - Replaced the memo-box title with `stageLabel` on progress invoices while keeping non-progress invoices unchanged.
   - Rendered the single-row, 4-column light-green Progress box (`Estimate total`, `Previously billed` with earlier invoice numbers or `none`, `This invoice`, `Remaining after this invoice`) directly below the memo box (including IC18's memo photo) and above `<table data-pricing>` with `break-inside: avoid` and aligned single-row proportions.
   - Rendered per-line `progress` details in the secondary line under the description without recomputing `amountCents`.
   - Updated progress discount rows to `{label} – this invoice's share of the {$total} estimate discount`.
   - Added the stage-specific footnote under the totals inside `[data-totals]` (`Deposit invoice: ...` vs `Progress invoice: ...`).
   - Kept CSS and HTML for non-progress invoices (without `billingStage`) 100% byte-identical to their predecessor SHA-256 goldens.

---

## Verification Results

### PB3 Unit, Template & Rendered-PDF Tests (`invoiceProgress.test.ts` — 8/8 passed)
- EST-1042 model checks:
  - Progress 2 (`PR-1058`): `previouslyBilledCents` = Deposit + Progress 1 with `["PR-1031", "PR-1044"]`, `remainingAfterCents = $260,000 − both − this one`, and Drip zones line detail `"Done to date: 26 of 26 zones · previously billed $11,500.00"` with authoritative `amountCents`.
  - Deposit (`PR-1031`): `"Deposit – 25% of the accepted estimate"`, `previousNumbers: []`, and `"Deposit: 25% of this line"` on all 10 lines.
  - Lump-sum line (Mainline, `1 lot`): `"Done to date: 60% · previously billed $12,125.00"`.
  - "As of this invoice" isolation: adding a later Final invoice does not alter Progress 1 or Progress 2 boxes.
  - Voided earlier bill excluded; manual extra line gets no progress detail.
- Template checks:
  - Progress box positioned after memo + IC18 memo photo and before `<table data-pricing>`.
  - Stage labels replace memo title; discount wording and Deposit/Progress/Final footnotes verified.
  - Non-progress (one-shot) draft and issued invoices match predecessor SHA-256 goldens byte-for-byte.
- Real Chromium + `pdftotext -layout` crowded first-page test:
  - Long memo + IC18 memo photo + 4-column progress box + 18 lines across 3 pages: verified all 4 progress box headings and all 4 dollar figures remain on a single horizontal row on page 1 above the lines table, with totals, discount wording, and footnote on the final page.

### PB3 Database Sequence & Issued-PDF Freeze Integration Test (`invoiceProgressPdf.integration.test.ts` — 1/1 passed)
- Built the complete 4-invoice EST-1042 sequence via PB1's real `billProjectDeposit`, `billProjectProgress` (×2), and `billProjectRemaining` against PostgreSQL and rendered all 4 PDFs with real Chromium:
  - Deposit (`PR-1001`) → Progress 1 (`PR-1002`) → Progress 2 (`PR-1003`) → Final (`PR-1004`, `$0.00` remaining) read cleanly in sequence.
- Issued-PDF freeze proof:
  - Progress 2's frozen PDF (`readIssuedInvoicePdf`) remained byte-for-byte identical after issuing Final (`PR-1004`) AND after voiding earlier Progress 1 (`PR-1002`), while a newly built draft after the void omitted `PR-1002` from its progress box.

### Existing Regression Suites
- All document tests (`artifacts/api-server/src/services/documents/`), `estimatePdf.test.ts`, `invoicePhotos.integration.test.ts`, `invoiceQbo.integration.test.ts`, `invoiceRevisions.integration.test.ts`, and `projectBilling.integration.test.ts`: **25/25 suites passed** (including `pagination.test.ts`, `proposal.test.ts`, and `proposalP4.test.ts` 54/54 when run with `--maxWorkers=1` to avoid parallel Chromium CPU contention).
- Pre-existing unrelated failure noted: `documentSettings.integration.test.ts` line 57 (`PREFIX_CATEGORY_MISMATCH` on `prefix: "MA"` with `category: "plants"`), untouched by PB3.

### Typecheck
- `pnpm run typecheck:libs`: Passed with 0 errors.
- `artifacts/api-server` typecheck: **0 errors** in all modified and newly added PB3 files (`invoicePdf.ts`, `invoiceIssuedPdf.ts`, `documents/invoice.ts`, `documents/invoiceProgress.test.ts`, `invoiceProgressPdf.integration.test.ts`); pre-existing unrelated errors remain in untouched files (`src/auth.ts`, `src/shared/schema.ts`, etc.).

### Publish Confirmation
- **Nothing was published.** No production database writes or deployments were performed.
