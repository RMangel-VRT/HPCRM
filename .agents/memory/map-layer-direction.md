---
name: Map layer upload direction
description: Agreed rules for the map-layer (KML/KMZ) upload rework across its slices (ML1–ML4).
---

- Build order is server → shared upload dialog/Property page → Maps page/Snow Plan link → card upload panel; each slice waits for its predecessor to merge.
- One editor allow-list everywhere: projected access role admin/office/mapping (account managers count as admin). Reading stays open to any active-company member.
- The schema-file layer catalog is the only list of layer types, labels and default colours; clients must not keep their own copies.
- ML4 colour rule (supersedes the rules file): standard layers always save their catalog colour (server ignores the client's); only custom layers pick, from the reserved custom list (presets minus catalog colours), unique among that customer's custom layers.
- The layer PATCH is one atomic "Save changes" for any of file/name/colour: validate every key before writing, write only sent keys.
- The client allow-list, error helper and Snow Plan refresh helper live in a shared maps client module and are re-exported by the upload dialog; the Maps page and panel reuse them rather than copying.
- Existing layer rows and stored files are never migrated, rewritten or cleaned up in this work.
- Every layer write must also refresh the Snow Plan read: queries never go stale on their own here, so a cached plan keeps showing "missing map" after an upload.
- Leaflet needs a browser window at import time; components that SSR-render the customer page must load the preview map lazily.

**Why:** the owner's shared rules file for the rework plus the ML4 brief; the old deny-list let crew supervisors and shop managers write.
**How to apply:** any map-layer route or UI change uses the shared allow-list and catalog; a mismatched company header is answered first by the app-wide captured-company guard (no `code` field), before module-level guards run.
