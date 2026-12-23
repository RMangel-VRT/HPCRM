---
name: Header bar direction
description: Approved CRM header redesign (Dec 23, 2026) — slice boundaries, what is approved vs open, and the New menu decision.
---

The design is in the attached "Header bar: design" note, and Randy approved its mockup. The mockup is on claude.ai, which the agent cannot open.

- **Slice 1, the bar** (one row, breadcrumbs or page name, combined bell, New with the current customer): built Dec 23, 2026. The bell's "Clear" means mark read (no delete endpoint); bell mark-all was dropped in favour of the pages' own buttons; "Clear all updates" uses per-item reads so Needs you is never touched.
- **Later slices:** 2 is search plus removing Tools, 3 is Crews, 4 is Weather. Their build order is NOT approved. Do not plan them until the user approves the order.
- **Open question:** what field roles see in search, crews and weather. Search must never return a record the user can't open, and gate codes need the same check.
- **New menu:** the user chose to keep the design's items: Task (submenu: Contract work, Billable work, To-do), Estimate request, Contract, More. This already matches today's menu.

**Why:** the user drafts one bounded slice at a time and has not approved the proposed order.

**How to apply:** after slice 1 merges, ask for the order and the field-role answer before drafting slice 2. Crew progress today comes from a dashboard summary that only admin and office can read, so field-role visibility affects the Crews slice's data source.
