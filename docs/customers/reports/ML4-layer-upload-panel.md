# ML4 — Card-based map layer upload panel: verification report

Fourth map-layer slice (ML1 server → ML2 shared upload dialog → ML3 Maps page + Snow Plan link → **ML4 card panel**).
Governing requirements: `attached_assets/Pasted--ML4-IrrigoPro-style-layer-upload-panel-Use-the-assigne_1797626743651.txt` and
`attached_assets/00-map-layer-rules_1797617172342.md`, except the color rule that ML4 changes (standard layers always
use their catalog color).

**Nothing was published.** No migration, backfill or rewrite of existing `customer_map_layers` rows or stored files.
Existing rows keep their stored colors. The development layer rows created during verification were deleted again
through the panel's confirmed Delete (table count back to 0).

## What changed

| Area | Result |
| --- | --- |
| Color rule | `CUSTOM_LAYER_COLORS` (preset colors minus every catalog color: Chartreuse, Deep Pink, Spring Green, Orange Red, Dodger Blue, White) beside the catalog in `lib/db/src/schema/schema.ts`, mirrored in the CRM `shared/schema.ts`. Standard creates save the catalog color regardless of the request and skip the in-use check. Custom creates must use a custom color (400 "Pick one of the custom layer colors.") not used by another custom layer (409 `MAP_LAYER_COLOR_IN_USE`). Standard creates accept a `name` (default: catalog label), trimmed, 1–80 characters. |
| Save changes (`PATCH`) | Strict body `{ kmlPath?, name?, color? }` (plain `.optional()`, no defaults, at least one key; unknown keys and `{}` are 400). Every key is validated first (file path/existence/ACL, name 1–80, custom-name uniqueness → 409 "Another custom layer is already named X.", color custom-only → 400 "Standard layers keep their own color.", custom color list and in-use rules), then all sent keys are written in one update. Keys not sent are never written. The storage update already sets `updated_at` on every update, so every PATCH moves it. |
| Shared KML reader | `src/lib/kmlFile.ts`: `parseKmlOrKmzBuffer` (same detection, behavior and error messages as before) and `countMapShapes`. `LayerMapViewer` keeps its fetch and calls the shared parser; rendering is unchanged. |
| Panel | New `components/maps/MapLayerUploadPanel.tsx`: one section per category with counts ("2 of 4 uploaded", "1 added"); Uploaded / Not uploaded / "+ Custom layer" cards that look different at a glance and are each a drop target; one inline editor (name, standard color swatch or custom color picker, current file with Download, drop area with Select file). Files are checked (type, 25 MB, empty, first of several), read in the browser, counted and previewed on a small non-interactive Leaflet map (`MapLayerPreview.tsx`, loaded lazily) before anything is sent. Save sends `upload-url` → PUT → `POST`, or `upload-url` → PUT (if a file is staged) → one `PATCH` of only the changed keys. Errors stay inline and end with "Nothing was changed."; a retry reuses an already-uploaded file and never rereads it. A stale `MAP_LAYER_EXISTS` create reopens as that layer's Edit with the file still staged. Confirmed delete, one save at a time ("Wait for the current upload to finish."), a `beforeunload` warning during a save, and the help box. |
| Shared helpers | `canEditMapLayers`, `MAP_LAYER_EDITOR_ROLES`, `mapLayerUploadErrorMessage`, `invalidateMapLayerReads` moved to `components/maps/mapLayerClient.ts` (avoids a dialog ↔ panel import cycle) and are re-exported from `MapLayerUploadDialog.tsx`, so existing imports keep working. |
| Placement | Maps page Edit Layers tab renders the panel in a `max-w-3xl` wrapper; the tab's Add layer button, per-category layer cards, the page's dialog usage and its delete mutation were removed. The View tab, deep link and `?tab=edit` are unchanged. `MapLayerUploadDialog.tsx` is now a thin `Dialog` (`max-w-3xl`, `max-h-[90vh]`, scrolling body, title `propertyMaps.addMapLayer`) around the panel that cannot close while a save runs; Esc inside the editor closes only the editor. The Property page keeps its Add layer button and layer table and now passes `customerName`. |
| Strings | New `propertyMaps` keys in en and es (plurals for shape and added counts). Removed keys no component uses any more: layerCategory, layerType, customName, kmlFile, selectLayerType, overrideDefault, noBaseLayers, noCommunityLayers, noSnowLayers, noCustomLayers, allColorsInUse, layerUploaded, replacesLayer, uploading, pickColor, chooseFile, noFileChosen, acceptsKml, customLayer, deleteLayer. |

## Tests

| Suite | Result |
| --- | --- |
| `api-server routes/customerMapLayers.test.ts` (ML1 suite, updated) | 34 pass — includes standard create with any color saved with the catalog color even when a custom layer uses it; custom create with a catalog color 400 and with another custom layer's color 409; PATCH `{ name }` rename and duplicate custom name 409; PATCH `{ color }` on custom and 400 on standard; PATCH `{ kmlPath, name, color }` in one update, and nothing written when any one key is invalid; empty body / unknown key 400; every PATCH moves `updated_at`. |
| `lib/kmlFile.test.ts` (new) | KML string and zipped KMZ both parse; shapes counted (null geometry excluded); parser errors kept. |
| `components/maps/MapLayerUploadPanel.rendered.test.tsx` (new) | 19 pass — every case listed in the brief: cards and states, drop on a card stages without sending, Save layer sequence with catalog color, single `PATCH { name }`, `upload-url` → PUT → one `PATCH { kmlPath, name }`, Save disabled when unchanged / no file, zero-shape and unreadable files, `.pdf` / >25 MB / empty / two-file drop, failed PUT with no POST and a retry without rereading, rejected PATCH retry reusing the upload, custom colors (catalog colors not offered, used ones disabled, first free pre-selected, none free), duplicate custom name, color-only PATCH, confirmed delete and inline delete failure, Cancel / Esc discard, `MAP_LAYER_EXISTS` recovery, single-save lock. |
| `components/maps/MapLayerUploadDialog.rendered.test.tsx` (rewritten) | 4 pass — wrapper renders the panel, Esc scoping, no close during a save, helpers still exported. `dialog-map-layer-upload` kept. |
| `pages/PropertyMapsPage.rendered.test.tsx` (updated) | 11 pass — Edit tab shows the panel inline in `max-w-3xl` with no Add layer button or dialog; delete is confirmed and a failure shows the server message inline. Other ML3 cases and test ids unchanged. |
| `components/customer/pages/PropertyPage.ml4.rendered.test.tsx` (new) | Add layer (`button-add-map-layer`) opens the panel dialog for the customer; the layer table (`layer-item-*`, show checkbox, actions menu) remains. |
| `components/LayerMapViewer.rendered.test.tsx`, `pages/CustomerDetail.cp2.rendered.test.tsx`, `components/snow` | Pass. |
| Snow `pages/__tests__` and CustomerDetail cp3 | Same 4 pre-existing failures recorded in the ML2/ML3 reports (cp3 "services KPI…", snowSB2/SB3/SB5 storm billing tests); none import a file changed here. |

## Typecheck

`tsc --build` for the shared libraries passes. CRM `tsc -p tsconfig.json --noEmit`: 205 errors before and after,
the same count recorded by ML2 and ML3; none in files changed by this slice. The api-server typecheck errors are
pre-existing and none are in `routes/customerMapLayers.ts` or its test.

## Development verification

The only real development sign-in is a crew supervisor, so the check ran (as in ML3) in headless Chromium against
the real CRM dev server, with the page's map-layer, customer and `/objects/` calls forwarded to a harness that
mounted the **real** ML1/ML4 map-layer route module and the real object-storage read on the development database,
signed in as the existing "Admin SB2" admin of the Synthetic SB2 fixture company (customer Aspen Townhomes). The
customer list and detail reads in the harness mirror the real routes' storage calls. Storage uploads were real
browser PUTs to the signed URLs. Unrelated reads were answered empty (with their real empty shapes) and other
writes were refused.

1. Maps → Aspen Townhomes → Edit Layers: the panel fills the `max-w-3xl` wrapper; every catalog type is a dashed,
   muted Not uploaded card with a hollow dot and an Upload button.
   ![Edit tab cards](assets/ml4/1-edit-tab-cards.jpg)
2. Upload on Mowing Zones, chose a KML: "3 shapes found · ready to save" with the preview; nothing was sent yet.
   ![Staged upload](assets/ml4/2-upload-staged.jpg)
   Save layer: `upload-url` 200 → PUT → `POST` 200 with `color: "#00FF00"` (catalog color). "Saved: Mowing Zones
   added with 3 shapes."; the card flipped to Uploaded.
   ![Saved new layer](assets/ml4/3-saved-new-layer.jpg)
3. Dragged a second KML onto the Mowing Zones card: the editor opened with "8 shapes found", the preview and
   "Saving will replace the current file."
   ![Drop on uploaded card](assets/ml4/4-drop-on-uploaded-card.jpg)
   Save changes: `upload-url` → PUT → one `PATCH { kmlPath }` 200, "Saved: file (8 shapes).". The View tab drew
   the 8 new shapes (`/objects/…_mowing_v2.kml` 200).
   ![View tab](assets/ml4/5-view-tab-new-shapes.jpg)
4. Renamed to "Front lawn mowing": one `PATCH { name }` 200, "Saved: name."; the card shows the new name.
   ![Renamed](assets/ml4/6-renamed.jpg)
5. + Custom layer → Add: Chartreuse pre-selected (first free custom color); "Dog Park" with a KML (2 shapes).
   ![Custom staged](assets/ml4/7-custom-staged.jpg)
   Save layer: `POST` with `color: "#7FFF00"`. Then Deep Pink → Save changes: one `PATCH { color: "#FF1493" }`,
   "Saved: color.".
   ![Custom color changed](assets/ml4/8-custom-color-changed.jpg)
6. A KML with no shapes showed "This file has no shapes to map…" and Save stayed disabled.
   ![Zero shapes](assets/ml4/9-zero-shapes.jpg)
7. Property page → Add Layer opened the same panel in the dialog, showing both saved layers.
   ![Property page dialog](assets/ml4/10-property-page-dialog.jpg)
8. Cleanup through the panel: Edit → Delete layer → confirm dialog → DELETE 200, for both layers.
   ![Delete confirm](assets/ml4/11-delete-confirm.jpg)
   `customer_map_layers` count is 0 again.
   ![After cleanup](assets/ml4/12-after-cleanup.jpg)

No page errors were recorded. The verification KML files remain in development object storage under the
Synthetic SB2 / Aspen Townhomes path (storage cleanup is out of scope). The harness, browser script, KML files and
run log are in the ignored `generated-artifacts/ml4/` directory.
