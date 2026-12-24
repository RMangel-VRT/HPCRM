---
name: Header bar direction
description: Approved CRM header redesign (Dec 23, 2026) — slice boundaries, approved order and field-role rules, and the New menu decision.
---

The design is in the attached "Header bar: design" note, and Randy approved its mockup. The mockup is on claude.ai, which the agent cannot open.

- **Slice 1, the bar** (one row, breadcrumbs or page name, combined bell, New with the current customer): built Dec 23, 2026. The bell's "Clear" means mark read (no delete endpoint); bell mark-all was dropped in favour of the pages' own buttons; "Clear all updates" uses per-item reads so Needs you is never touched.
- **Slice 2, search and customer preview:** built Dec 24, 2026; the Tools button is gone.
- **Approved by Randy (Dec 23):** build order 1 bar, 2 search, 3 crews, 4 weather; field-role rules as in slice 2 (office all; field/chemical managers full customers; other field roles map-only; field tickets assigned-only; no hint of types a viewer can't have). Gate codes only for full-customer roles.
- **Next is slice 3, Crews.** Do not start it until the user asks.
- **New menu:** the user chose to keep the design's items: Task (submenu: Contract work, Billable work, To-do), Estimate request, Contract, More. This already matches today's menu.

**Why:** the user drafts one bounded slice at a time.

**How to apply:** reuse the shared search access rule rather than restating roles. Crew progress today comes from a dashboard summary that only admin and office can read, so field-role visibility affects the Crews slice's data source.
