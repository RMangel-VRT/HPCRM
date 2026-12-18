---
name: Map layer upload direction
description: Agreed rules for the map-layer (KML/KMZ) upload rework across its three slices.
---

- Build order is server → shared upload dialog/Property page → Maps page/Snow Plan link; each slice waits for its predecessor to merge.
- One editor allow-list everywhere: projected access role admin/office/mapping (account managers count as admin). Reading stays open to any active-company member.
- The schema-file layer catalog is the only list of layer types, labels and default colours; clients must not keep their own copies.
- The client copy of the editor allow-list and the upload error helper live with the shared upload dialog; the Maps page reuses them rather than copying.
- Existing layer rows and stored files are never migrated, rewritten or cleaned up in this work.
- Every layer write must also refresh the Snow Plan read: queries never go stale on their own here, so a cached plan keeps showing "missing map" after an upload.

**Why:** the owner's shared rules file for the rework; the old deny-list let crew supervisors and shop managers write.
**How to apply:** any map-layer route or UI change uses the shared allow-list and catalog; a mismatched company header is answered first by the app-wide captured-company guard (no `code` field), before module-level guards run.
