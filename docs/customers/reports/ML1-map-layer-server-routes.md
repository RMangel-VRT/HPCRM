# ML1 — Map layer server routes: verification report

First of three map-layer upload slices (ML1 server → ML2 shared upload dialog → ML3 Maps page).
Governing requirements: `attached_assets/ML1-server-map-layer-routes_1797617172344.md` and
`attached_assets/00-map-layer-rules_1797617172342.md`.

**Nothing was published.** No migration, backfill or rewrite of `customer_map_layers` rows or stored
files was made, and no development database rows were written during verification.

## What changed

| Area | Result |
| --- | --- |
| Layer catalog | `MAP_LAYER_CATEGORIES`, `MAP_LAYER_CATALOG`, `MAP_LAYER_TYPES` and `mapLayerTypeMatchesCategory()` sit beside `MAP_LAYER_PRESET_COLORS` in both schema files with today's values, labels and colours. `MapLayerCategory`/`MapLayerType` derive from them, so `MapLayerType` now includes `ice_melt_buckets`. |
| Insert schema | `category`/`layerType` enums derive from the constants; a refinement requires `custom` ⇔ `custom` and otherwise the type's own catalog category. |
| Route module | The five handlers moved from `routes.ts` to `routes/customerMapLayers.ts` (`registerCustomerMapLayers`), registered where the old handlers were. Static imports only. Success paths and shapes are unchanged (list → array, create/patch → row, upload-url → `{ uploadURL, objectPath }`, delete → 200 `Deleted`). |
| Shared guard | 401 signed out; 409 `X-Company-Id` mismatch; 403 writes unless `accessRole` is admin/office/mapping (account managers project to admin); 404 `MAP_LAYER_CUSTOMER_NOT_FOUND` for a customer outside the active company, on every route including GET. |
| Upload URL | Only `.kml`/`.kmz` (else 400 `MAP_LAYER_FILE_TYPE`). Signed through `ObjectStorageService.getScopedUploadURL()` with key `map-layers/<company>/<customer>/<timestamp>_<safeName>`, the same `PRIVATE_OBJECT_DIR` mechanism the create step reads. |
| Create | In order: schema parse (server sets company/customer) → path must be under `/objects/map-layers/<company>/<customer>/` with no `.`/`..`/empty segments → duplicate catalog type or custom name (409 `MAP_LAYER_EXISTS`) → colour in use (409 `MAP_LAYER_COLOR_IN_USE`) → file must exist (409 `MAP_LAYER_FILE_MISSING`) → company-read ACL → insert. |
| Replace (PATCH) | Body is strictly `{ kmlPath }`; layer must belong to the URL's customer (404 `MAP_LAYER_NOT_FOUND`); same path and file checks; **sets the company-read ACL on the new file**; updates `kml_path` only. Superseded file stays in storage. |
| Delete | 404 unless the layer belongs to the URL's customer in the active company; file stays in storage. |
| Errors | Module errors are JSON `{ code, message }` with plain sentences; unexpected errors are logged with the error object and return 500 `MAP_LAYER_FAILED`. |

Small addition beyond the plan: the upload file-name sanitizer also collapses runs of dots
(`a..kml` → `a.kml`), because the scoped signer rejects any `..` and would otherwise return a 500.

## Tests

`artifacts/api-server/src/routes/customerMapLayers.test.ts` — 24 tests, all passing. Covers scoped
signing and `/objects/map-layers/<company>/<customer>/` paths; `.pdf` rejection; create success + ACL;
paths for another customer/company (including `..` and the customer-documents namespace); duplicate
catalog type and custom name; colour in use; missing file; PATCH ACL on the new file, extra keys,
foreign paths, missing file; PATCH/DELETE 404 for another customer's layer; `crew_supervisor`,
`field`, `shop_manager`, `field_manager`, `landscape_supervisor` read but get 403 on every write;
`mapping`, `office`, `admin`, `account_manager` write; 401/409/404 guard; coded 500; catalog
refinement (rejects `snow`+`mowing`, accepts `ice_melt_buckets`).

Related suites still pass: `customerDocuments.test.ts`, `customerDocumentObjects.test.ts`,
`customerDocumentRawAccess.test.ts` (api-server) and `LayerMapViewer.rendered.test.tsx` (CRM).

## Typecheck

`pnpm run typecheck` at the root: library build passes; the api-server and CRM leaf checks were
already failing before this slice. An isolated archive of `HEAD` (outside the workspace, removed
afterwards) gave the baseline:

| Package | Baseline errors | After ML1 | New errors |
| --- | --- | --- | --- |
| api-server | 585 | 580 | 0 (5 `TS7030` disappeared with the removed handlers) |
| highplains-crm | 205 | 205 | 0 (normalized lists identical) |

The remaining failures (implicit returns in `routes.ts`, `rootDir` errors from tests importing CRM
files, etc.) are unrelated to map layers and were left alone.

## Development verification

1. **Server pipeline against real object storage** — the real route module and real
   `MapLayerObjects`, with an office-role editor in the Randy development company and an in-memory
   layer repository (so no database rows were written):
   - `.pdf` upload URL → 400 `MAP_LAYER_FILE_TYPE`.
   - Upload URL for a `.kml` → 200; browser-style PUT to the signed URL → 200; object path
     `/objects/map-layers/<company>/<customer>/…_ML1_verify_outline.kml`.
   - Create with a never-uploaded path → 409 `MAP_LAYER_FILE_MISSING`.
   - Create → 200; a different company member (Randy) can read the file via the real ACL check.
   - Second create for the same type → 409 `MAP_LAYER_EXISTS` ("This property already has a
     Community Outline layer. Upload to replace it.").
   - Replacement upload before PATCH: member read **false** (what the old PATCH left behind);
     PATCH → 200; member read **true**.
2. **Rendered on the Property page** — real dev CRM and API in headless Chromium, signed in as
   Randy (a real company member) so `/objects/*` used the real session, real storage and real ACL.
   Only the client role gate (`/api/auth/me` role fields) and the map-layer list GET were answered
   locally (the list pointed at the files above); writes were refused.
   - Created file: `/objects/…_ML1_verify_outline.kml` → 200, outline drawn.
     ![Created layer rendered](assets/ml1/property-map-first.jpg)
   - Replacement file: `/objects/…_ML1_verify_outline_v2.kml` → 200, larger outline drawn.
     ![Replacement layer rendered](assets/ml1/property-map-second.jpg)
   - The 403 console entries in the first run came from other page endpoints that the real server
     correctly refuses for a crew supervisor; they do not involve map layers.
3. **Live API as Randy (crew supervisor)** — GET list 200 `[]`; POST upload-url 403
   `MAP_LAYER_FORBIDDEN`; unknown customer 404 `MAP_LAYER_CUSTOMER_NOT_FOUND`; signed out 401
   `MAP_LAYER_SIGN_IN`. A mismatched `X-Company-Id` returns 409 from the app-wide captured-company
   guard, which runs before this module and answers `{ message }` without a `code`; the module's own
   `MAP_LAYER_COMPANY_CHANGED` branch is covered by the route tests.

The three verification KML files remain in development object storage under the Aspen Ridge
Apartments path (storage cleanup is out of scope). Harness scripts and raw outputs are in the
ignored `generated-artifacts/ml1/` directory.

## Notes for ML2/ML3

- Existing clients keep working: success shapes are unchanged and they already send customer-scoped
  paths. Clients still show generic toasts; ML2 should show the returned `message`.
- Duplicate/colour checks are read-then-insert without a database constraint, so two simultaneous
  creates for the same type can still both succeed (no schema changes were in scope).
