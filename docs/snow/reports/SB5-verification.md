# Snow Billing SB5 — Verification Report

**Task:** Snow Billing SB5: Optional measurement photo per property  
**Date:** December 14, 2026  
**Environment:** Local development only — **nothing was published and no production database writes were performed.**

---

## Summary of Changes

1. **Schema & Storage Guard**
   - Added `.migration-backup/migrations/0126_snow_storm_photos.sql` creating `snow_storm_photos` with `NOT NULL customer_id`, `storage_object_path`, `mime_type` (`CHECK (mime_type = 'image/jpeg')`), `file_size` (`CHECK (file_size > 0)`), `original_file_name`, `caption`, `taken_at`, foreign keys to `companies`, `snow_events`, `customers`, and `users`, `UNIQUE (snow_event_id, customer_id)`, and an index on `(company_id, snow_event_id)`.
   - Mirrored `snowStormPhotos` in `lib/db/src/schema/schema.ts` and `artifacts/highplains-crm/src/shared/schema.ts`, and added Zod input contracts in `lib/db/src/snowBillingContracts.ts`.
   - Added the `snow-photos/` storage prefix and `allowSnowPhoto` guard to `artifacts/api-server/src/objectStorage.ts`.
   - Wired IC18's `artifacts/api-server/src/services/invoicePhotos.ts` seam to read `snowStormPhotos` via Drizzle (`storageObjectPath`, `takenAt`, `caption`) with `{ allowSnowPhoto: true }`.
   - Left `snow_event_attachments` and its legacy routes untouched.

2. **Storm Photo API & OpenAPI**
   - Added `artifacts/api-server/src/services/snowStormPhotoStorage.ts` (HMAC-signed upload grants, `snow-photos/pending/` staging, `snow-photos/accepted/{uuid}.jpg`) and `artifacts/api-server/src/services/snowStormPhotos.ts`.
   - Added 6 endpoints under `/api/snow-events/:id/photos` (`GET /`, `POST /upload-url`, `POST /`, `PATCH /:photoId`, `DELETE /:photoId`, `GET /:photoId`) in `artifacts/api-server/src/routes/snowBilling.ts`, gated by `snowPhotoGate` (`admin`, `office`, or `canSeeBilling`).
   - Normalized all uploaded images (including iPhone HEIC and renamed-HEIC `.jpg`) via IC18's `normalizeUploadedImage` to upright JPEG, returning `415` with the standard message on non-images, replacing existing property photos with post-commit old-object cleanup, allowing edits on locked storms until that property's invoice is issued (`409`), validating customer membership on the storm (`422`), and recording storm log entries.
   - Updated `lib/api-spec/openapi.yaml` and regenerated `@workspace/api-client-react` and `@workspace/api-zod`.

3. **Storm Flow UI (Step 2 & Step 3)**
   - Extended IC18's `PhotoDropZone` (`artifacts/highplains-crm/src/components/photos/PhotoDropZone.tsx`) with `compact` and `inline` single-file variants (no `capture` attribute).
   - Added `artifacts/highplains-crm/src/components/snow/SnowPropertyPhotoSlot.tsx` and wired it into Step 2 (`StopWorkLanes.tsx`) and Step 3 accumulation-check rows (`StormReviewPanel.tsx`), keeping photos editable on locked storms until the property's invoice is issued.
   - Updated `StormSummaryBox.tsx` on Step 3 serviced cards to show the read-only photo preview (with `"→ JPG"` when converted) and a **Change** link back to Step 2, or quiet secondary optional text when no photo is attached. No storm-wide photo slot exists anywhere.
   - Added English and Spanish translations in `artifacts/highplains-crm/src/i18n/locales/en.ts` and `es.ts`.

4. **Invoice Link Creation & Draft Sync**
   - Updated `createStormInvoices` in `artifacts/api-server/src/services/snowBilling.ts` to attach an `invoice_photos` row (`source_type = 'snow_storm_photo'`, `placement = 'memo'`) only for properties that have a storm photo.
   - Synced post-creation photo adds, replacements, caption edits, and removals to that property's draft snow invoice only; issued invoices remain frozen.

---

## Verification Results

| Check | Command | Result |
|---|---|---|
| OpenAPI codegen + lib typecheck | `pnpm --filter @workspace/api-spec run codegen` | Passed |
| Schema drift, required SQL objects, declaration parity | `pnpm --filter @workspace/scripts run check-schema-drift` | Passed (all 3 checks clean) |
| Typecheck (touched files) | `pnpm run typecheck` | Zero new errors in any SB5-touched files (pre-existing baseline errors exist in unrelated files) |
| Backend integration tests (SB1–SB5 + IC18) | `pnpm --filter @workspace/api-server exec vitest run src/routes/snowSB1.integration.test.ts src/routes/snowSB2.integration.test.ts src/routes/snowSB3.integration.test.ts src/routes/snowSB4.integration.test.ts src/routes/snowSB4a.integration.test.ts src/routes/snowSB4b.integration.test.ts src/routes/snowSB5.integration.test.ts src/services/imageNormalize.test.ts src/services/invoicePhotos.integration.test.ts` | 9/9 files passed (53/53 tests) |
| Frontend rendered tests (SB1, SB2, SB5, SB4b, PhotoDropZone) | `pnpm --filter @workspace/highplains-crm exec vitest run src/pages/__tests__/snowSB1.rendered.test.tsx src/pages/__tests__/snowSB2.rendered.test.tsx src/pages/__tests__/snowSB5.rendered.test.tsx src/components/snow/__tests__/StormSummaryBox.sb4b.rendered.test.tsx src/components/photos/PhotoDropZone.rendered.test.tsx` | 5/5 files passed (12/12 tests) |
| Dev workflows | Restarted `artifacts/api-server: API Server` and `artifacts/highplains-crm: web` | Both running cleanly |

## Confirmation
- Nothing was published to production.
- No production database writes were made.
- `snow_event_attachments` and its legacy routes remain completely untouched.
