# EQ5: Office pages

Office overview, list, four-tab unit page, renewals, policies and accounts,
sell or retire, safer delete and registration reminders. No schema change (EQ1
added the columns). Nothing was published or written to Production.

## Changed files

- API, new: `routes/equipmentOffice.ts`, `services/equipmentOffice.ts`,
  `lib/equipmentRegistrationFlags.ts`.
- API, changed: `routes/routes.ts` (old unit write routes removed, export and
  file rules), `routes/flags.ts`, `routes/shop.ts`, `index.ts` (hourly sweep).
- Shared: `lib/db/src/equipmentReports.ts` (new), `flag-tags.ts`.
- CRM, new: `pages/equipment/` (Overview, Renewals, Accounts),
  `components/equipment/office/`, `lib/equipmentOffice.ts`.
- CRM, changed: `EquipmentList`, `EquipmentDetail`, `NewEquipment`,
  `EquipmentRail`, `navConfig`, `searchPages`, `App.tsx`, `en.ts`, `es.ts`.
- `docs/ownership/data-ownership-map.md`.

## What people will notice

- Equipment opens on the Overview for admin and office, and on the Shop board
  for the shop manager.
- **The shop manager can no longer retire or delete units.** Delete is admin
  only, and only for a record with no history.
- The shop manager can still add units, but cannot enter plate or registration.
  The plate counts as part of registration.
- Mileage, hours, service intervals, last service date and insurance date are
  gone from the forms. The server refuses them.

## Audit notes

- The Overview needs EQ6's 12-month cost and replacement suggestion, so both
  calculations (EQ6 sections 2 and 4) were built here. EQ6 should reuse them.
- "Spent in 12 months" has no page to open until EQ6. The office's replacement
  decision is saved by the server, but its control arrives with EQ6's
  Replacement plan page.
- Snow reads retired units unchanged. Teams are warned about, never edited.

## Acceptance

| Item | Evidence |
| --- | --- |
| Shop manager gets 403 for office fields, pages and actions; can save identification and fuel card | `equipmentOffice.integration.test.ts` |
| A new date on the linked document shows everywhere, with no copy | same file (overview, renewals, accounts, shop settings) |
| A Dec 19 registration stays Dec 19 | same file and `EquipmentIdentity.rendered.test.tsx` |
| Snow pages work, including for a retired unit | same file (team read after retiring) and the Snow test files |
| Export works and has the five new columns | same integration file |

## Tests

- New: `equipmentReports.test.ts`, `equipmentOffice.integration.test.ts` (real
  PostgreSQL), `EquipmentOffice.rendered.test.tsx` (English and Spanish).
- `equipmentPatch.test.ts` was removed with the handler it tested. Its cases
  are in the new integration test. The Snow route test now uses the new router.
- CRM full suite: 54 failures in 20 files remain, the same test names as on the
  starting code. CRM typecheck: 207 errors, unchanged.
- API: the 134 test files that touch equipment, snow, flags or the route file
  ran together: 2488 passed, 76 failed, 126 skipped. The failing files were
  rerun on the starting code (75 failed). Three failures appeared only in the
  combined run (two cleanup timeouts and a deadlock); rerun on their own,
  none of them recurred. API typecheck: 584 errors, down from 588.

## Browser check

The real CRM dev server with every `/api` request answered by sample data and
writes refused (`assets/eq5-*.jpg`), at 390px and desktop. It proves layout and
wording, not server behaviour. No page scrolls sideways; the section tab strip
scrolls on phones, as before. The check found one page that failed to load in
development (`<Choices<View>` in the list), which is fixed.

No one has tried these pages signed in against real data.
