# EQ4: Cutover and shop home

Old equipment tickets are copied into shop jobs, the old screens are closed and
the shop manager has a home page. No schema change. Nothing was published or
written to Production. **Publish together with EQ3.**

## Changed files

- API, new: `services/legacyEquipmentCopy.ts` (the copy, run at startup after
  the other backfills), `routes/legacyEquipmentCutover.integration.test.ts`.
- API, changed: `routes/routes.ts` (old writes answer 409, history checks the
  company), `routes/shop.ts` and `services/shopJobs.ts` (old-link lookup,
  copied jobs keep their zero labor rate), `storage.ts` (`openJobCount`, unused
  ticket writes removed).
- Shared: `lib/db/src/equipmentService.ts` (a saved labor rate also applies
  before a job is finished), `openJobCount` in both schema files.
- CRM, new: `pages/shop/ShopHome.tsx`, `pages/LegacyEquipmentTicketRedirect.tsx`,
  `components/equipment/UnitJobs.tsx`, `pages/shop/ShopHome.rendered.test.tsx`.
- CRM, changed: the four ticket screens, `EquipmentList`, `EquipmentDetail`,
  `NewTicket`, `Dashboard`, `App.tsx`, `en.ts`, `es.ts`.
- CRM, removed: `EquipmentTicketDetail`, `ShopManagerDashboard`.
- `docs/ownership/data-ownership-map.md`.

## What people will notice

- **Field, chemical and irrigation managers no longer see equipment tickets**
  on their Tickets pages for units they operate. Shop work is now separate from
  tickets, and these roles cannot open Equipment.
- Field roles no longer count equipment tickets in "My Work" totals.
- The unit page has a Jobs tab (open shop jobs and linked Shop To-Dos) and a
  Service history tab of finished jobs. Unit and list "new ticket" buttons are
  gone; "Log a problem" replaces them.
- A unit with copied history can no longer be deleted, only retired.

## What the audit found

- `jobTotalCents` ignored a job's saved labor rate until it was finished, so an
  open copied ticket with hours would have been costed twice.
- The old write routes did not check that the unit belonged to the company.
  A ticket pointing at another company's unit is not copied.

## Choices where the slice was silent

- **Do next** shows exactly the six groups in the slice. A plain "Up next"
  problem on a unit that can run and has no snow role is on the board but not
  here (the mockup would list it last). The same is true of an "Up next" service
  job, such as one copied from a `new` maintenance ticket.
- A copied job keeps a zero labor rate when finished if the old ticket is done
  or carried hours or a total. An open ticket with neither is costed at the
  shop rate when the shop finishes it.
- A finished ticket with no completed or closed date uses its last-updated day.
- Old priority, due date and assignee have no place on a shop job and are not
  carried over. The reporter is saved as the job's creator.
- Hours or a total that the job columns cannot hold (negative, or 10,000 hours
  and up) are kept in the note instead.
- A company whose copy fails is rolled back, logged with codes only and retried
  at the next start. The server still starts, so **check the startup log for
  `failedCompanies: 0` after Publish**.
- An old link with no matching job opens the Shop board.

## Verification

- Real-database test: statuses, kinds, job numbers, dates, totals, history and
  photos; a second run changes nothing; old rows and units are unchanged; no
  readings or service records; old writes answer 409; history and old-link
  lookups are company-scoped.
- With the shop, equipment patch and service math tests: 51 pass, 1 skipped.
- Rendered tests in English and Spanish for the home, unit jobs and old links.
- Live check against Development with a throwaway company (removed after):
  the startup copy logged 4 copied, 0 failed; the three old writes answered 409;
  an old link opened its job with the $412.50 total; the unit listed the open and
  finished copies; the home rendered at 390px and 1280px with no sideways scroll
  and no page errors. Screenshots: `assets/eq4-home-390.jpg`,
  `assets/eq4-home-desktop.jpg`.
- Full CRM suite: 54 tests in 20 files fail here and on the untouched code. One
  `NewContractPage` test timed out once under load and passes alone.
- Typecheck adds no errors (CRM 207 as before; API 588, was 592). The API
  production build succeeds.

## Left open

- The old read endpoints and tables stay for one release.
- Copied photos keep the storage permissions they had. The web app never had a
  way to add equipment ticket photos; if Production has some added another way,
  open one after Publish to confirm it loads.
- Development had no equipment tickets, so the copy was proven on seeded test
  companies. Compare the startup log's counts by status with Production's old
  tickets after Publish.
