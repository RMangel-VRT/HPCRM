# ML3 — Maps page editing and Snow Plan link: verification report

Third of three map-layer upload slices (ML1 server → ML2 shared upload dialog → **ML3 Maps page + Snow Plan link**).
Governing requirements: `attached_assets/ML3-maps-page-editing_1797617172344.md` and
`attached_assets/00-map-layer-rules_1797617172342.md`.

**Nothing was published.** No migration, backfill or rewrite of existing `customer_map_layers` rows or
stored files. The one development layer row created during verification was deleted again through the UI
(table count back to 0).

## What changed

| Area | Result |
| --- | --- |
| Editor gate | `CustomerMapManager` uses the shared `canEditMapLayers(user.accessRole)` (admin, office, mapping; account managers project to admin). Editors get the View / Edit Layers tabs (`tab-view-map`, `tab-edit-layers`); everyone else keeps the full-screen read-only viewer unchanged. The `isMappingUser` / `canEdit` pair is gone. |
| Shared dialog | Add layer (`button-add-map-layer`) opens `MapLayerUploadDialog`. The page's upload state, mutations, `handleFileUpload`, inline dialog, `LAYER_TYPES` and `PRESET_COLORS` were removed. Layer cards are one list per `MAP_LAYER_CATEGORIES` entry, with type labels from `MAP_LAYER_CATALOG`. Existing test ids are kept. |
| Delete | Same per-layer button and behaviour; its error toast now shows the server's `message` through `mapLayerUploadErrorMessage()` (given an optional fallback key, so a delete failure without a server message says "The layer couldn't be deleted"). The button gained an accessible name. |
| Snow Plan refresh | New `invalidateMapLayerReads()` in the dialog file refreshes the layer list and `/api/snow/plan`. The dialog, the Maps page delete and the Property page delete all use it. Without it the Snow Plan kept its cached "missing map" state after an upload (queries never go stale on their own in this app). |
| Deep link | `/dashboard/maps?customerId=<id>[&tab=edit]`: a customer in the loaded list opens as before; otherwise it is loaded with `GET /api/customers/<id>`. A 404 leaves the list and shows "That property wasn't found."; other failures show "That property couldn't be loaded." `tab=edit` opens the Edit tab for editors and is ignored for others. Runs once. |
| Snow Plan link | `SnowMapButtons` missing-map button navigates to `/dashboard/maps?customerId=<id>&tab=edit`. Nothing else in the component changed. The Field customer list link is unchanged. |
| Strings | New `propertyMaps` keys in en and es: layersHeading, customLayer, deleteLayer, layerDeleteFailed, propertyNotFound, propertyLoadFailed. The Edit tab's two hard-coded strings now use them. |

The Maps list still loads one page of customers (first 200); paging/search is out of scope.

## Tests

| Suite | Result |
| --- | --- |
| `pages/PropertyMapsPage.rendered.test.tsx` (new) | 11 pass — admin, office, mapping see both tabs; field and crew_supervisor get the read-only viewer with no tabs or Add layer; Edit tab lists catalog labels and Add layer opens the shared dialog; delete failure shows the server message once; deep link without `tab` opens View with no extra fetch; out-of-list id fetches `/api/customers/<id>` and opens Edit; `tab=edit` ignored for field; 404 keeps the list and shows the not-found toast once. |
| `components/snow/SnowMapButtons.rendered.test.tsx` | Pass with the new `&tab=edit` URL. |
| `components/maps/MapLayerUploadDialog.rendered.test.tsx`, `components/LayerMapViewer.rendered.test.tsx`, `pages/CustomerDetail.cp2.rendered.test.tsx` | Pass. |
| Snow suites (`components/snow`, `pages/__tests__`) and CustomerDetail suites | 135 pass, 4 fail: CustomerDetail cp3 "services KPI…" (pre-existing, recorded in the ML2 report) and three storm-billing tests in snowSB2/SB3/SB5 (storm invoice lines, Step 4 panel, missing AuthProvider in the SB5 test). None of those three import any file changed here; only additive locale keys are shared. |

## Typecheck

CRM `tsc -p tsconfig.json --noEmit`: 205 errors before and after this change, with identical normalized
file/code lists — the same count recorded by ML2. None are in files changed by this slice.

## Development verification

The development database's only real sign-in is a crew supervisor, so the check ran in headless Chromium
against the real CRM dev server, with the page's API calls forwarded to a harness that mounted the **real**
ML1 map-layer route module and the **real** snow route module on the development database, signed in as the
existing "Admin SB2" admin of the Synthetic SB2 company (a fixture company with a dated Snow 26/27 season and
four snow-contract properties, none with a snow map). The customer list and customer detail reads in the
harness mirror the real routes' storage calls. The storage upload was a real browser PUT to the signed URL.
Unrelated endpoints were answered empty and other writes were refused.

1. Snow Plan → By property: Aspen Townhomes' map button is amber (`data-state-map="missing"`); 4 need a snow map.
   ![Snow Plan, map missing](assets/ml3/1-snow-plan-missing.jpg)
2. Clicking it navigated to `/dashboard/maps?customerId=…&tab=edit`; the Edit Layers tab was selected for the admin.
   ![Maps Edit tab](assets/ml3/2-maps-edit-tab.jpg)
3. Add Layer opened the shared dialog; Snow Season → Truck Plow, real KML chosen.
   ![Shared upload dialog](assets/ml3/3-upload-dialog.jpg)
   Upload: upload-url 200 → storage PUT → POST 200; one success toast; the layer card shows "Truck Plow".
   ![Layer listed](assets/ml3/4-layer-listed.jpg)
4. View Map drew the layer (`/objects/map-layers/…_ML3_verify_truck_plow.kml` 200).
   ![View tab](assets/ml3/5-view-tab.jpg)
5. Browser Back to the Snow Plan (client-side, cached plan): the plan refetched and Aspen's map button
   became `has` (not amber); "need a snow map" dropped to 3.
   ![Snow Plan, map present](assets/ml3/6-snow-plan-present.jpg)
6. `/dashboard/maps?customerId=does-not-exist&tab=edit`: the list stayed and the toast read "That property wasn't found."
   ![Not-found toast](assets/ml3/7-not-found-toast.jpg)
7. Cleanup through the UI: Edit tab → delete → DELETE 200; the card disappeared. `customer_map_layers` count is 0 again.

No page errors were recorded. The verification KML file remains in development object storage under the
Synthetic SB2 / Aspen Townhomes path (storage cleanup is out of scope). The harness, browser script, KML and
run log are in the ignored `generated-artifacts/ml3/` directory.
