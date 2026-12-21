# RC3 — Line Defaults by Trade, Trade-Grouped Pickers, and Trade Colours

**Date:** 2026-12-21
**Scope:** RC3 (pre-cutover safe defaults, quick-item validation, trade-grouped pickers, QuickBooks item name preview, line trade chips, section QuickBooks destination tags, and EstimateReviewRail grid ordering).
**Publish status:** Nothing was published.

## Summary of Changes

### 1. Active-cell-gated defaults, quick-item validation, and `qboItemName`
- `artifacts/api-server/src/services/qboItems.ts`:
  - Added `activePostingKeySet(companyId, tx)` returning active posting keys with `POSTING_KEY_META[key].defaultActive` fallback for unprovisioned keys.
  - Updated `listRevenueGrid(companyId)` to return `qboItemName` for every cell, applying the `plants` → `landscape_materials` fallback when `plants` has no own `qboItemId`.
- `artifacts/api-server/src/services/invoiceFeeders.ts`:
  - Gated `buildRecordedWorkInvoiceLines` labor defaults on `activePostingKeySet`: irrigation rate-card line stays `irrigation_labor`, otherwise `maintenance_labor` when active (fallback `landscape_labor`).
  - Gated `equipment` ticket work lines: uses the line's own active `*_equipment` key if it has one, else `maintenance_equipment` when active (fallback preserves today's mapping).
- `artifacts/api-server/src/services/snowBilling.ts`:
  - Gated `createStormInvoices` `ice_melt` line category on `snow_materials` active status (fallback `snow_services`); all other kinds stay `snow_services`.
- `artifacts/api-server/src/services/estimateQuickItems.ts` & `artifacts/api-server/src/services/estimateServiceCategories.ts` & `artifacts/api-server/src/services/estimateCatalogSaves.ts`:
  - New equipment quick items and equipment custom catalog saves default to `landscape_equipment` when active, falling back to `landscape_labor` when inactive.
  - Enforced quick-item posting key validation: equipment items require an active equipment-type key (or the row's already-stored key on update, or `landscape_labor` pre-cutover when no equipment-type estimate key is active); fee items require `fees_surcharges`; service items and service categories require an active estimate posting key.
  - Preserved the custom-catalog-save boundary (`UMBRELLA_MISMATCH` on service-category default drift).

### 2. Trade-grouped pickers and custom chips
- Added shared UI primitives in `artifacts/highplains-crm/src/components/revenue/RevenueTradeUI.tsx` (`TRADE_ICON`, `TYPE_ICON`, `TradeChip`, `TypeIcon`, `TradeGroupedSelectItems`, `compareGridOrder`, `groupPostingKeysByTrade`) using RC1 `--trade-*` CSS tokens.
- Updated `artifacts/highplains-crm/src/hooks/use-revenue-grid.ts` to expose `qboItemName`, `itemByKey`, and `hasData`.
- Updated `artifacts/highplains-crm/src/lib/customLine.ts` and `artifacts/highplains-crm/src/components/estimates/CustomLineForm.tsx`:
  - Grouped custom-line chips by trade in `REVENUE_TRADES` order with trade chips and type icons, showing only active cells allowed on the document (including prefix filtering on PR/MA/SN invoices and service categories placed under their default key's trade).
  - Preserved no default selection, disabled "Add line" until a chip is picked, existing catalog save targets, and the "This category cannot be saved to a catalog" notice on chips without targets.
  - Updated the "Posts to" preview to `Trade · Type → <QuickBooks item name>` (or `Not linked` when unlinked).
- Grouped category selects by trade in `AddLineDialog.tsx` (`FreeForm`), `RecordWorkDialog.tsx` (plus active-cell-gated equipment default mapping), `ServicesCatalog.tsx`, and `EquipmentFeesCatalog.tsx` (with kind-filtered options and active-cell-gated equipment default).

### 3. Line trade chips, section QuickBooks tags, and Review Rail
- `artifacts/highplains-crm/src/components/estimates/EstimateSectionCard.tsx`:
  - Added small `TradeChip` + `TypeIcon` + type label under each line name (covers both Estimate Builder and Invoice Editor).
  - Added dashed `QuickBooks → <item>` (or `QuickBooks → Not linked`) tags in section headers listing distinct QuickBooks destinations for the section's lines.
- `artifacts/highplains-crm/src/components/estimates/EstimateReviewRail.tsx`:
  - Ordered umbrella buckets in canonical trade × type grid order and rendered `TradeChip` + `TypeIcon` + type label on each bucket row. No new totals panel was added.
- Added English and Spanish translations in `en.ts` and `es.ts`.

## Verification Results

- **Typecheck (`pnpm run typecheck`):**
  - `lib/db` (`tsc --build`), `artifacts/highplains-mobile`, `artifacts/mockup-sandbox`, and `scripts`: passed cleanly.
  - `artifacts/api-server` and `artifacts/highplains-crm`: 0 errors in any file added or modified by RC3 (pre-existing errors remain only in untouched files such as `src/shared/schema.ts`, `src/auth.ts`, and unrelated test files).
- **API Server tests (Vitest, real PostgreSQL):**
  - `src/services/rc3Defaults.integration.test.ts` + `src/routes/qboItems.test.ts`: **21/21 passed** (covers `qboItemName` with `plants` fallback, active/inactive feeder labor & equipment defaults, active/inactive snow `ice_melt` default, and equipment/fee/service quick-item validation).
  - `src/services/invoiceFeeders.integration.test.ts`: **16/16 passed**.
  - `src/services/estimateCatalogSaves.integration.test.ts`: **17/17 passed**.
  - `src/routes/snowSB5.integration.test.ts`: **5/5 passed**.
  - `src/services/invoiceEditor.integration.test.ts` (`--testTimeout=30000`): **10/10 passed**.
- **CRM rendered tests (Vitest + jsdom):**
  - `src/components/estimates/CustomLineForm.rc3.rendered.test.tsx`: **5/5 passed** (required selection, `Trade · Type → <QBO item>` / `Not linked` preview, Equipment active-cell gating, no-catalog notice, SN prefix filtering, line trade chips, section QuickBooks destination tags, and `EstimateReviewRail` grid ordering).
  - `src/pages/EstimateBuilder.rendered.test.tsx`, `src/pages/EstimateBuilder.slice47.rendered.test.tsx`, `src/components/tickets/RecordWorkDialog.rendered.test.tsx`, `src/pages/QuickBooksSetup.rendered.test.tsx`: **70/70 passed** (75/75 total across the 5 CRM files).
- **Pre-cutover safety:** With no new cells turned on, all invoice draft line categories and QuickBooks item mappings remain identical to pre-RC3 behavior.
- **Publishing:** Nothing was published.
