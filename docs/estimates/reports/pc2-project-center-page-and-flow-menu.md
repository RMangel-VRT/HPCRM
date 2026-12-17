# PC2 · Project Center page and flow menu

**Nothing was published.** All work is in this development fork; no deployment was started or requested.

## What changed

- **Sidebar.** Business › Estimates is now **Project Center** ("Centro de proyectos"), same position, admin and office only, `FolderKanban` icon, linking to `/dashboard/projects` and active on both `/dashboard/projects*` and `/dashboard/estimates*`. The dashboard's Estimates tile keeps its label, count and link; it now takes its icon and permission from the `projects` nav key.
- **Flow menu (`FlowRail`).** Reusable numbered menu: title, boxed All projects, "The project flow", five coloured steps with connecting lines, subs, the Scheduling shortcut card, and the Catalog/Settings tool panel (new `--rail-panel` token, light and dark). Counts show only on Requests, Ready to schedule and Needs Billing, and only above 0. Below 768px it becomes the pill strip (steps, subs, shortcut, divider, tools), tinted per step, and scrolls the active pill into view.
- **Project Center menu.** Wired to `GET /api/projects/counts` (30s stale time, keyed by company and user). Catalog/Settings reuse the Estimates rail's keys and destinations with the shorter menu-only labels; the Estimates rail heading is now "Catalog".
- **Step band (`StepBand`, `StepTracker`, `StepPipeline`).** Reusable colour-band header with breadcrumb, eyebrow ("Step n of 5 · Name · sub"), title, description, watermark number, the five-dot tracker and the All-projects pipeline bar. Ready for PC3/PC4.
- **Projects page (`/dashboard/projects`).** Views all · work · ready to schedule · scheduled · in progress · needs billing · closed via `?view=`; search, size (All / $10K+ / $50K+) and manager filters; six tiles over the current view (All: not closed), Needs Billing lit only above 0; the two-row grouped table (Progress / Money) with section rows on All in flow order, step chips on single-step views, hint pills, visit lines and Create invoice buttons; table skeleton, empty and Invoice-Center-off states. Every figure comes from PC1's endpoints; every colour from PC0 tokens (no hex in components).
- **Last bill paid/unpaid.** `ProjectListItemDto.lastInvoice` now carries the invoice's `paymentState` (from the PC1 ledger) so the Last bill column can say "paid" or "unpaid". Additive field only.
- **Projects in progress retired.** Deleted the page, hook, API constant, Invoicing rail item, path constant, strings, the `GET /api/invoices/projects-in-progress` route, `listProjectsInProgress` and the now-unused `ProjectInProgressItemDto`. `/dashboard/invoicing/projects` redirects to `/dashboard/projects?view=needs_billing`. Project drafts in Invoicing keep their Project billing box.

## Screenshots

The development database has no admin session or accepted-estimate projects available to sign in with, and no data was seeded. Screenshots therefore come from the real running CRM dev server in Chromium, with the signed-in user and the two Project Center endpoints answered by a read-only fixture (seven projects modelled on the mockup; every other API call answered empty, writes refused).

| View | Desktop (1440px) | Narrow (390px) |
|---|---|---|
| All projects | ![](assets/pc2/all-desktop.jpg) | ![](assets/pc2/all-narrow.jpg) |
| Work · Scheduled | ![](assets/pc2/work-scheduled-desktop.jpg) | ![](assets/pc2/work-scheduled-narrow.jpg) |
| Needs Billing | ![](assets/pc2/needs-billing-desktop.jpg) | ![](assets/pc2/needs-billing-narrow.jpg) |
| Closed | ![](assets/pc2/closed-desktop.jpg) | ![](assets/pc2/closed-narrow.jpg) |

## Tests

New:
- `src/components/nav/FlowRail.test.tsx` (8): step fills when a sub is active; counts only on the three action items and only above 0 (and hidden while loading); every step/sub href; the Scheduling shortcut links out; Catalog/Settings short labels and destinations; narrow pill strip order, divider and active pill.
- `src/components/nav/StepBand.test.tsx` (6): eyebrow with sub label, title, description, watermark; All-projects band without a step; Spanish eyebrow; tracker past/current/future states and links; pipeline segments sized by count and linked.
- `src/pages/ProjectCenterPage.rendered.test.tsx` (15) with a 7-project fixture covering every step: section rows only on All in flow order; each view's filter, band and tile sums; Needs Billing tile lit only above 0; hint pills; Create invoice, row, visit-line and estimate-fallback hrefs; Last bill paid/unpaid; search, size and manager filters; loading → empty; Invoice Center off; narrow pills and Spanish.

Updated:
- `navConfig.test.ts`: `projects` key and icon, route roles, active on `/dashboard/estimates/builder/x`, admin and office only.
- `SectionRouter.rendered.test.tsx`: Estimates tile maps to the `projects` nav key and still renders its link and label.
- `routes.regression.test.tsx`: Project Center route roles and the `/dashboard/invoicing/projects` redirect to the Needs Billing view.
- `estimatesRail.test.tsx`: "Catalog" heading.
- `ProjectBilling.pb2.rendered.test.tsx`: removed the Projects-in-progress tests; Invoicing rail keys without `projects`.
- API `projectProgress.integration.test.ts`: `lastInvoice.paymentState` is `paid` on a closed project.

Results:
- New and changed CRM tests: all pass.
- API `projectProgress.integration.test.ts`: 12/12 pass against the development database.
- `estimatesRail.test.tsx` (4 plant-page navigation cases) and `settingsNav.test.ts` (4 cases) fail identically on an untouched HEAD copy; they are pre-existing and unrelated.
- Full CRM suite: 2,309 passed, 70 failed in 22 files. The same 70 tests fail with the same names on an untouched HEAD copy (estimates rail plant routing, settings navigation, snow, scheduling, statements, contracts and others). This slice adds no new failures.
- Typecheck: no diagnostics in any file this slice touched; the CRM and API packages carry the same pre-existing diagnostics as before (for example `App.tsx` effect returns and the API's untyped shared-schema calls).
