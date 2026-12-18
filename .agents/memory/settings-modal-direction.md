---
name: Settings modal direction
description: Approved Dec 17, 2026 direction for moving all settings into one modal; read before any Settings work.
---

Read `attached_assets/Pasted--Settings-modal-design-Status-approved-direction-Dec-17_1797611655597.txt` and `attached_assets/settings-modal-RULES_1797611654014.md` before planning or changing Settings.

Rule: one shared registry of settings pages is the only source of page keys, order, groups and visibility; client list, deep links, redirects and server read checks all read it. Visibility follows "can open an app page the setting affects"; write access never widens; view-only pages show a lock.

**Why:** Randy approved the single-modal design (Spark-style) with wider view-only access accepted as a consequence, but explicitly no write widening.

**How to apply:** Only S1 (shell) and S2 (visibility/view-only) were written up front; S3 (QuickBooks page), S4 (My account, Team) and S5 (catalogs, Labor rates, Snow billing) are written after S1–S2 merge against the code then — do not plan them from the design summary alone. QuickBooks review queue, Company documents, Notifications and Service checklists are not settings.

Rule: the modal's settings-link interception must run before page-level unsaved-edit guards (window capture, not document), and a dirty page's own confirm dialog decides switch/close via `unsavedGuard.requestLeave`.

**Why:** Email wording and Service calendar install document-capture link guards; if they ran first while dirty, the pending target became the legacy redirect route instead of a modal switch.

**How to apply:** keep shared shell components that tests render without an auth provider (the sidebar) on prop-supplied viewers, not auth hooks; S2 permission work should change the registry roles only, not the link/redirect plumbing.

Rule (S2): a page's edit rule is one row per page; where a page mixes endpoints with different write gates (Seasons: months admin-only, season records admin/office/chemical manager), the page follows the strictest save and stays view-only for the others — the server gates are unchanged.

**Why:** the spec asked for "today's write rule" per page as a single table; widening the page to the looser endpoint would expose the stricter save's controls.

**How to apply:** when S3–S5 add pages, add both a `seeRoles` row and an edit-table row; widen only GET gates via the registry's read helper, and prove each widened read with "viewer 200 / outsider 403 / same-route writes 403". Several older api-server fixtures set only `activeRole` (no `accessRole`) and already fail; set `accessRole` explicitly in new fixtures.
