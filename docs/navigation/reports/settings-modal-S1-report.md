# Settings modal S1 — the modal shell

Settings is now one modal window that opens over whatever page the user is on. The 19 pages that were in Settings moved in unchanged and keep today's visibility. **Nothing was published.**

## What changed

- **One list of settings pages.** `lib/db/src/settingsPages.ts` is browser-safe and holds the six groups, the 19 pages in today's order, and each page's `listRoles` and `openRoles`. Both role lists were copied from the old rail and routes. It also exports the helpers `settingsPagesFor`, `canOpenSettingsPage`, `defaultSettingsPage` and `resolveSettingsKey`, plus the four old aliases. It replaces `SETTINGS_SECTIONS`.
- **Page views.** `components/settings/settingsPageViews.tsx` maps each key to a lucide icon and a lazily loaded component. Thirteen keys render `SettingsPage section=<key>`. The other six render their own standalone pages.
- **The modal.** `components/settings/SettingsModal.tsx` uses the managed `Dialog` and is mounted once inside `BreadcrumbsProvider`, next to `AppSidebar`.
  - The open page is stored in the URL as `?settings=<key>`. Every other query parameter is kept byte-for-byte.
  - Opening adds a history entry, switching pages replaces it, and closing removes the parameter with `replace`. Back closes the modal.
  - A bad or forbidden key is replaced by the viewer's default page. Viewers with no default page get no modal.
  - The left side reuses `SectionRail`, which gains optional item icons and keeps its pill row on narrow screens. The right side scrolls on its own.
  - Escape, the close button and clicking outside all close the modal, and focus returns to the element that opened it.
  - When a page has unsaved edits, switching or closing calls `unsavedGuard.requestLeave(target)`. The page's own confirm dialog then decides.
- **Links and old URLs.**
  - A click listener catches same-origin links to `/dashboard/settings`, `/dashboard/settings/<key>` and `/dashboard/seasons`. Each link opens or switches the modal over the current page.
  - Cmd, Ctrl, Shift and Alt clicks, middle clicks and `target` other than `_self` are left alone.
  - Every old settings route and alias, plus `/dashboard/seasons`, now redirects to `/dashboard?<other params>&settings=<key>`. Each redirect stays behind the same `ProtectedRoute` roles it had before.
  - `my-mailbox` keeps its rule: anyone who is not admin, office or super admin goes to `/dashboard`.
  - The Gmail OAuth callback still links to `/dashboard/settings/shared-mailboxes`, which the redirect covers. No server change was needed.
- **Pages.**
  - `SettingsPage` now takes a `section` prop. It no longer has its own rail wrapper, breadcrumbs or page heading, and its admin checks for documents, contracts and database are unchanged.
  - The six standalone pages lost only their rail wrapper and breadcrumbs. They keep their own title rows.
  - `SettingsRailLayout.tsx`, `settingsNav.ts` and its test were deleted, and the settings check was removed from `App.tsx`'s `isRailPage`.
- **Entry points.**
  - The sidebar Settings item keeps its `href` and role visibility, and shows as active while the modal is open.
  - The profile menu has a new **Settings** item, below Notifications, for the same roles as the sidebar item. It opens the viewer's default page.
  - The Seasons back button on `SeasonDetail` and the notification-template link on `CampaignDetail` now open the modal directly.
- **Translations.** Added `profile.settings` ("Settings" / "Configuración") and `settings.modal.close` ("Close settings" / "Cerrar configuración"). `DialogContent` takes an optional `closeLabel`, which defaults to "Close".

## Differences from the slice file

- **Click listener placement.** The link listener is on `window` in the capture phase, not on `document`. Email wording and Service calendar install their own document-capture `guardLinkClick`. While a page was dirty, that guard would run first and send the user to the redirect route. On `window`, the modal sees the click first, and switching or closing then goes through the unsaved-edits rule.
- **Links the viewer may not open.** A settings link whose key resolves to nothing for this viewer is not intercepted. It falls through to the route gates, so today's access-denied behaviour stays the same.
- **QuickBooks OAuth return.** `?qbo=connected|error&reason=` used to be cleared by dropping the whole query string. Now only `qbo` and `reason` are removed, so the `settings` parameter and any other parameters survive.
- **Content padding.** The content area uses `p-6 md:p-8` as the slice file says. On desktop it also has extra right padding so a page's title-row button does not sit under the close button. On narrow screens the pill row leaves space for the close button.
- **Pending leave adds a history entry.** When a page's own confirm dialog accepts a pending leave, it navigates with a push, as it does for sidebar links today. Discarding a dirty page to switch or close therefore adds one history entry.
- **Page count.** The slice file counts 19 pages and the design summary says 18. This build follows the slice file's 19.

## Verification

### Automated tests

- **New `components/settings/settingsPages.test.ts`** replaces `settingsNav.test.ts`. It covers:
  - the same 19 keys, order, groups and labels in English and Spanish
  - visible pages per role: admin, account manager and super admin see all 19; office sees subcontractors, property managers, service calendar and email wording; other roles see none
  - open rules: office can also open shared mailboxes and QuickBooks customer mapping; notification templates is admin-only
  - aliases and default pages
  - one view and one icon for every key
  - every old route kept behind its previous role gate, and the `my-mailbox` rule
  - URL helpers that keep encoded parameters
- **New `components/settings/SettingsModal.rendered.test.tsx`** mounts the real `AppSidebar`, `SettingsModal` and the real `Route`s. It covers:
  - clicking the sidebar Settings item on `/dashboard/estimates` opens the modal, keeps Estimates mounted (mounted once), keeps `?tab=open` and highlights the sidebar item; switching pages replaces the history entry
  - Escape closes the modal, restores the URL and returns focus to the Settings item
  - the close button is labelled "Close settings" / "Cerrar configuración" and the profile item "Settings" / "Configuración"
  - the profile-menu item opens office's default page
  - `/dashboard/settings/email-wording?from=mail` redirects to `/dashboard?from=mail&settings=email-wording` and shows Email wording
  - office opening `?settings=features` lands on `property-management`; a field user opening `?settings=company` gets no modal and no Settings entries
  - with dirty Email wording, switching shows the leave confirm: cancel stays and keeps the edit, discard switches; closing with Escape also asks, and discard closes
  - with dirty Service calendar, switching shows its confirm: stay keeps the edit, leave switches
- **Updated tests:**
  - `SettingsPage.navigation` replaces the stale rail tests. Before this work, two of them were already failing because subcontractors was missing from their expectations.
  - `SettingsPage.features`, `SettingsPage.qbo`, `ServiceCalendar.rendered`, `SettingsLicenseMove.rendered`, `SettingsFlags.rendered`, `SectionRail.test` (icons) and `routes.regression` (Seasons redirect and SeasonDetail back button).

Results are in the table below.

### Browser check

The development database's only sign-in is a crew supervisor, so the screenshots were taken from the real running CRM dev server with headless Chromium. `/api/auth/me` returned an admin or office fixture, GET requests returned fixtures or empty data, and writes were refused. No data was created or changed.

Checks, for both admin and office:

- **Open:** clicking the sidebar Settings item on `/dashboard/notifications` gave `?settings=company` (admin) or `?settings=property-management` (office).
- **Switch:** choosing another page changed the parameter in place.
- **Close:** Escape removed the parameter, and focus returned to `nav-settings`.
- **Redirect:** loading `/dashboard/settings/email-wording?from=mail` landed on `/dashboard?from=mail&settings=email-wording`.

| Screenshot | Shows |
| --- | --- |
| ![](assets/settings-modal-s1/admin-1-page-before.jpg) | Page before opening |
| ![](assets/settings-modal-s1/admin-2-modal-open.jpg) | Admin: modal opened from the sidebar, Company profile |
| ![](assets/settings-modal-s1/admin-3-switched.jpg) | Admin: switched to Seasons |
| ![](assets/settings-modal-s1/admin-4-direct-url.jpg) | Direct URL `?settings=subcontractors` over another page |
| ![](assets/settings-modal-s1/admin-5-narrow.jpg) | Narrow screen: pill row, with room for the close button |
| ![](assets/settings-modal-s1/office-2-modal-open.jpg) | Office: four visible pages, default Property managers |

### Checks

| Check | Result |
| --- | --- |
| Settings-related Vitest files (31 files touching settings, sidebar, routes, rail or dialog) | 31 files, 511 tests. The first run found one regression: `AppSidebar` began reading auth through `useOpenSettings`, which broke `InvoiceCounts.rendered` (6 tests) because that test renders the sidebar without an auth provider. The fix: the sidebar now passes its own role props to `useOpenSettingsFor`. After the fix, the affected files plus the other sidebar tests passed: 6 files, 83 tests. |
| `pnpm run typecheck` | `typecheck:libs` (`tsc --build`) passed. The CRM check reports 205 diagnostics. No separate pre-change baseline count was taken, but none of them is in a new file, and the four in files this slice touched (`App.tsx` lines 200 and 232, `SettingsPage.tsx` lines 400 and 401) are on lines this slice did not change. No new file has a diagnostic. `api-server` fails on existing `shared/schema.ts` drizzle typing, which this slice did not touch. |

## Not done here

- No permission changes and no view-only mode; those are S2.
- No QuickBooks, catalog, Labor rates, Team, My account or Snow work; those are S3–S5.
- No server, schema or data changes. **Nothing was published.**
