# Header bar slice 1: the bar — implementation report

Date: December 23, 2026. Governing design: `attached_assets/Pasted--Header-bar-design-Status-Dec-23-2026-Mockup-approved-b_1798058601478.txt` (mockup approved by Randy). Only slice 1 was built; search, crews and weather are not started and their order is not yet approved.

## What was built

| Area | Result |
|---|---|
| One row | The header is a single `h-14` row: sidebar toggle, page name or breadcrumbs, then the bell, Tools and New. The separate breadcrumb row is gone. |
| Page name | Pages that publish breadcrumbs show them in the bar, with unchanged labels and links. Other pages show a name from the longest active sidebar item the viewer can see, then a section default (Tools pages, Notifications, Equipment tickets and others), then "Dashboard". The breadcrumb setter/items split is unchanged, so publishers still do not subscribe to what they publish. |
| One bell | The separate mentions button is removed. The bell has **Needs you** (mentions, overdue, due today, assigned) and **Updates** (everything else). Only unread items appear; each has its open action and a clear (×) button that uses the existing mark-read endpoint and cache updates. Updates has "Clear all updates", which clears only the visible update rows, one read call each (never the filtered read-all, so Needs you is untouched). Footer links reach the Mentions and Notifications pages. No pulse. New-notification toasts are unchanged. |
| New with customer | Items are unchanged (Task → Contract work / Billable work / To-do; Estimate request; Contract; More). On a customer page a removable customer chip appears and every item link carries `customerId`. Removing the chip applies to that customer only. New remains admin/office only and fetches nothing for other roles. |
| Tools | Unchanged; slice 2 removes it when search ships. |
| Phone | Breadcrumbs collapse to Home and the current page, which truncates. The bell and New stay on the row with no horizontal overflow at 390 px. |
| Text | New `headerBar.*` labels in English and Spanish. |

No server, database, migration or publish change.

### Deviations and decisions
- **Bell badge total** = server unread mentions + server unread general notifications (the two count endpoints), so the badge agrees with the sidebar and pages. Tab counts come from the loaded unread lists.
- **"Mark all read" is no longer in the bell.** The Notifications and Mentions pages keep their own mark-all buttons.
- **Clear = mark read.** No delete endpoint exists and none was added.

## Verification

- New `src/components/HeaderBar.rendered.test.tsx` (24 tests): page-name fallback for nav, section and unknown paths, and role-visible items only; breadcrumbs inside the single header row and phone collapse; bell tabs, counts, unread-only rows, footer links, no `animate-pulse`; single clear and "Clear all updates" (exact PATCH calls, no read-all); Spanish labels; `customerIdFromLocation` / `withCustomer`; customer chip, prefilled hrefs and chip removal; blank links off customer pages; New hidden for field_manager, crew_supervisor and mapping.
- Updated `Mentions.rendered.test.tsx` and `nav/routes.regression.test.tsx` for the combined bell (header assertions now use the bell; the bell's mark-all case became page-only).
- Related suites: Mentions, HeaderBar, all `components/nav`, TicketDetail render-loop and TJ1, LegacyFlowGuardrails, NewTicket preselection and NewContractPage — 15 files, 325 tests passed. CustomersList CP4, InvoiceCounts and settingsPages — 3 files, 26 tests passed.
- CRM TypeScript: no errors in changed files. The two `App.tsx` TS7030 errors at lines 199/231 predate this work.

### Screenshots

Captured from the running CRM dev server with Chromium; every `/api/*` request was intercepted (admin `/api/auth/me` fixture, synthetic notifications and customer, writes refused). No data was read or written. The customer QuickBooks card was answered with an error because it is outside this check.

- `assets/header-bar-slice-1/header-bell-needs-you.png` — Notifications page, bell open on Needs you.
- `assets/header-bar-slice-1/header-bell-updates.png` — bell on Updates.
- `assets/header-bar-slice-1/header-new-with-customer.png` — customer page, New open with the customer chip; "More" links to `/dashboard/tickets/new?customerId=cust-1`.
- `assets/header-bar-slice-1/header-phone.png`, `header-phone-customer.png` — 390 px; header `scrollWidth` equals `clientWidth` (390).
