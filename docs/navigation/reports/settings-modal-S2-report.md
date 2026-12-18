# Settings modal S2 — who sees each page, and view-only

People now see a Settings page when they can open an app page that the setting affects. Who can **change** each page is exactly as before. People who can see a page but not change it get a view-only version with a lock. **Nothing was published.**

## What changed

- **Registry (`lib/db/src/settingsPages.ts`).**
  - S1's `listRoles`/`openRoles` are replaced by one "shown to" rule per page (`seeRoles` plus a `seeBilling` flag) and a `usedBy` list.
  - Admins, account managers (through `accessRole`) and super admins see every page.
  - New helpers: `hasSettingsPages`, `settingsReadAllowed`, `canEditSettingsPage` and `settingsEditorsKey`. `SETTINGS_EDIT_ROLES` records today's write rule for each page.
  - The default page is now the viewer's first visible page, so office opens on Documents instead of Property management.
- **Entry points.** The sidebar Settings item, the profile-menu Settings item and every old settings/seasons redirect route use `hasSettingsPages`. Field managers, chemical managers, irrigation managers, landscape supervisors and billing-tagged members now get Settings. Field, crew supervisor, shop manager and mapping users without the billing tag still get neither entry.
- **View-only UI.**
  - In the modal list, pages the viewer cannot change show a `Lock` icon.
  - Every page starts with a shared header (`SettingsPageHeader`) that shows "Used by" chips. In view-only mode it also shows "View only. {who} can change this."
  - Every page component takes `readOnly`. In view-only mode, add, edit, delete, reorder, import, seed and save controls are hidden, and inputs, switches, month chips and selects are disabled. Search, filters, tabs and view/preview actions still work.
  - Email wording and Service calendar take `canWrite` from `!readOnly`.
  - The Documents, Contracts and Database tabs follow the registry instead of `isAdmin`.
  - English and Spanish strings were added.
- **Documents preview.** The estimate PDF preview shows only for users who can read estimates (admin and office). Billing-tagged members of other roles see the settings without it, and estimate access is not widened.

## Reads widened (GET only; "allowed today OR can see the page")

| Read | New viewers |
|---|---|
| `GET /api/settings` | Seasons/Benchmarks viewers. Non-admins get only `companyId`, `companyName`, `mowingSeasonMonths`, `cleanupSeasonMonths` and `hourlyRateBenchmarks`; never `featureFlags` or the mailbox defaults |
| `GET /api/seasons` | Seasons viewers |
| `GET /api/crews` | Crews viewers |
| `GET /api/service-type-templates` | Work item template viewers |
| `GET /api/service-calendar` | Service calendar viewers |
| `GET /api/chemical-notification-templates` and `/:id` | Notification template viewers |
| `GET /api/email-templates` | Email wording viewers |
| `GET /api/subcontractors/**` (router gate, GET/HEAD only) | Subcontractors viewers |
| `GET /api/settings/documents` and `/renderer` (router gate, GET/HEAD only) | Documents viewers |
| `GET /api/qbo/connection`, `/customers/cache`, `/customers/mapping`, `/customers/unbound-count` | QuickBooks customer viewers |

**Extra reads beyond the slice table:**

- The `/:id` template detail, which the notification template view opens.
- `/api/settings/documents/renderer`, the PDF engine status on the Documents page.
- The subcontractor insurance certificate GET, which falls under the same `/api/subcontractors` GET gate.
- The four QuickBooks customer page reads listed above.

**Not widened:**

- Eligible supervisors.
- Template `/:id/campaigns` and the template preview POST.
- The `/dashboard/seasons/:id` detail page.
- Estimates.
- Sync status and every QuickBooks sync/bind/promote action.

No POST, PUT, PATCH or DELETE check changed.

## Differences from the slice file

- **Billing-tagged office user.** The slice file asks for a billing-tagged office user without the estimate preview. Office can read estimates on the server, so office keeps the preview. The rendered test uses a billing-tagged **field** user, who sees Documents without the preview. A second test confirms that office keeps the preview.
- **Seasons is admin-only to change.** The page follows the season-months save, which is admin-only. Season records still accept office and chemical manager writes on the server, which is unchanged, but the page shows view-only for them.

## Verification

- **Registry and rendered tests:** all pass. CRM settings, nav, Documents, Crews, Service calendar and QuickBooks files: 31 files, 430 tests pass. They cover:
  - visibility per role and for the billing tag
  - account manager treated as admin
  - every S1 `openRoles` role still opens its page
  - the edit table
  - a field manager sees Crews view-only with the lock and no New crew button, plus Seasons, Service calendar and the other rows
  - a field user gets no Settings in the sidebar or profile menu
  - Documents without the preview for a billing-tagged non-estimate user
- **Older failing tests:** 7 tests in 2 CRM files still fail. Their fixtures omit `accessRole` (`CustomerSyncControls`, `EstimateSettings`), and neither file nor its components were touched here.
- **Server tests:** each widened read is covered with 200 for a new viewer, 403 for an outsider, and 403 for writes on the same routes. `GET /api/settings` as office has no `featureFlags`. The tests are in:
  - `settingsReadWidening.test.ts` (new; it runs the real routes.ts handlers and the service-calendar router)
  - `crewLinks.integration.test.ts` (real database)
  - `snowRoster.integration.test.ts`
  - `documentSettings.test.ts`
  - `qbo.customers.test.ts`
- **Fixture fix:** `documentSettings.test.ts` was already failing because its fixture lacked `accessRole`. The fixture now sets it, and the file passes.
- **Failures that were already there:** 9 tests in `serviceCalendar.integration.test.ts` return 500, and 55 older tests in `qbo.customers.test.ts` fail on fixtures without `accessRole`. The service-calendar failures happen the same way with this task's route change reverted. The QuickBooks failures come from the unchanged admin and admin/office gates, not the new read gate.
- **Restart check:** the API server and web workflows restart cleanly, and the changed modules load through Vite.
- **Typecheck:** the project-wide type errors that were already there remain. No new type errors are on changed lines.
