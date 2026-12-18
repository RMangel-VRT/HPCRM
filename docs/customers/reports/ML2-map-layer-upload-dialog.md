# ML2 — Shared map-layer upload dialog: verification report

Second of three map-layer upload slices (ML1 server → **ML2 shared upload dialog** → ML3 Maps page).
Governing requirements: `attached_assets/ML2-shared-upload-dialog_1797617172344.md` and
`attached_assets/00-map-layer-rules_1797617172342.md`.

**Nothing was published.** No migration, backfill or rewrite of `customer_map_layers` rows or stored
files was made, and no development database rows were written during verification.

## What changed

| Area | Result |
| --- | --- |
| Shared dialog | New `components/maps/MapLayerUploadDialog.tsx`. Category select, layer type from `MAP_LAYER_CATALOG` (or a required name for Custom), optional custom name, a "This replaces the current file for …" line when the type (or custom name, case-insensitive) already exists, colour picker hidden on replace, taken colours disabled, a type's default colour pre-selected only if free, a "Choose file" button that does not upload, and an Upload button with a spinner. |
| Upload steps | Upload URL → browser PUT to storage (a failed or non-2xx PUT stops with "The file could not be uploaded…", no row is written) → PATCH `{ kmlPath }` on replace or POST on create. The company-switch check runs after every await. On success the layer list is invalidated, one success toast shows and the dialog closes. |
| Errors | `mapLayerUploadErrorMessage()` shows the server's `{ message }` (ML1 coded errors), falling back to the generic message. Exactly one toast per failure; the dialog stays open and filled, the chosen file name is kept, and the input value is cleared so the same file can be chosen again. |
| Editor check | `canEditMapLayers()` / `MAP_LAYER_EDITOR_ROLES` (admin, office, mapping — the server's allow-list) live in the dialog file for ML3 to reuse. `CustomerDetail.tsx` uses it for the Property page. |
| Property page | `PropertyPage.tsx` no longer defines upload state, mutations, the inline dialog, `LAYER_TYPES` or `PRESET_COLORS`; it renders the shared dialog and takes type labels from the catalog. Existing test ids are kept. |
| Viewer | `LayerMapViewer.tsx` no longer defines `LAYER_TYPES`; colours fall back to the catalog. Each loaded entry records its `kmlPath`; a changed path triggers a refetch (late responses for an older path are ignored), and the GeoJSON layer is keyed by id + path so Leaflet redraws. Layers removed from the list are dropped. |
| Strings | New `propertyMaps` keys in en and es: replacesLayer, upload, uploading, fileUploadFailed, pickColor, companyChanged, chooseFile, noFileChosen, acceptsKml. |

`PropertyMapsPage.tsx` (Maps page) was not touched; ML3 replaces its copy.

## Tests

| Suite | Result |
| --- | --- |
| `components/maps/MapLayerUploadDialog.rendered.test.tsx` (new) | 7 pass — create order upload-url → PUT → POST only after Upload; replace sends PATCH with colour picker hidden; custom name match is case-insensitive; PUT 500 → no POST, upload-failed message, form kept, same file re-selectable; POST 409 `MAP_LAYER_COLOR_IN_USE` message shown once; generic fallback; taken catalog colour → none selected, Upload disabled. |
| `components/LayerMapViewer.rendered.test.tsx` | 4 pass, including the new kmlPath-change refetch / removed-layer test. |
| `pages/CustomerDetail.cp2.rendered.test.tsx` | Passes, including a new Add Layer gating test: admin, office, mapping see it; crew_supervisor, field do not. |
| CustomerDetail cp1/cq7 and the snow/Snow Plan suites | Pass. |
| `pages/CustomerDetail.cp3.rendered.test.tsx` | 14 pass, 1 fail ("services KPI counts skipped…", missing `chip-attention-serviceSetup`). The same test fails on an isolated archive of unchanged `HEAD`, so it is pre-existing and unrelated to map layers. |

## Typecheck

CRM `tsc -p tsconfig.json --noEmit`: 205 errors before (isolated `HEAD` archive) and 205 after; the
normalized file/code lists are identical, so this slice adds no errors. The remaining errors predate
this work.

## Development verification

Real CRM dev server and real API in headless Chromium, signed in as Randy (a real company member) so
`/objects/*` reads used the real session, storage and ACL. The real ML1 route module ran in the
harness as an **office** editor in the same company with an in-memory layer repository (so no
database rows were written), and the browser's map-layer requests were forwarded to it. Only the
client role fields of `/api/auth/me` were changed to office; other writes were refused. The storage
upload was a real browser PUT to the signed URL.

1. Add Layer is visible for office. Picking Mowing Zones pre-selects its free catalog colour.
   Choosing a file sent no request.
2. Wrong file type (`.txt`): one toast with the server's message "Choose a .kml or .kmz file.";
   dialog stayed open with the file name kept.
   ![Server message on a wrong file type](assets/ml2/error-toast.jpg)
3. Create with a real KML: upload-url 200 → storage PUT 200 → POST 200; one success toast; dialog
   closed; the layer row appeared and the polygon was drawn (`/objects/…_ML2_verify_mowing.kml` 200).
   ![First version rendered](assets/ml2/property-map-first.jpg)
4. Replace: choosing Mowing Zones again showed the replace line and hid the colour picker.
   ![Replace dialog](assets/ml2/replace-dialog.jpg)
   Upload-url 200 → PUT 200 → PATCH 200; still one layer row; **without a page reload** the viewer
   fetched `/objects/…_ML2_verify_mowing_v2.kml` (200) and drew the larger polygon.
   ![Replacement rendered without reload](assets/ml2/property-map-second.jpg)

Observation: in some runs the Vite dev overlay showed "(unknown runtime error)". The page recorded
these as Chromium's "ResizeObserver loop completed with undelivered notifications" notice, raised
when the Layer Type dropdown opens (the shared dropdown's positioning observer). It has no error
object, affects nothing, and the dev overlay is not present in production builds.

The verification KML files remain in development object storage under the Aspen Ridge Apartments
path (storage cleanup is out of scope). The harness script and raw run log are in the ignored
`generated-artifacts/ml2/` directory.

## Notes for ML3

- Import `MapLayerUploadDialog`, `canEditMapLayers` and `mapLayerUploadErrorMessage` from
  `components/maps/MapLayerUploadDialog.tsx` rather than copying them into the Maps page.
- The dialog invalidates `["/api/customers", customerId, "map-layers"]`; any Maps-page list query
  under that prefix refreshes with it.
