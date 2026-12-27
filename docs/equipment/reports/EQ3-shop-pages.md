# EQ3: Shop pages

The Equipment rail, shop board, job page, meter check, parts, schedule, history,
service plans and the Log a problem dialog. Nothing was published or written to
Production. No schema change. Publish together with EQ4.

## Changed files

- CRM, new: `pages/shop/` (seven pages and their rendered test), `components/equipment/`,
  `lib/shop.ts`, `lib/equipmentUpload.ts`.
- CRM, changed: `App.tsx`, `WorkPageLayout.tsx`, `searchPages.ts`, `pageName.ts`,
  `en.ts`, `es.ts`, and the three equipment pages (now inside the rail).
- API: `routes/routes.ts` (equipment file routes), `routes/shop.ts`,
  `services/shopJobs.ts`, `routes/shopJobs.integration.test.ts`.

## What the audit found

- The unit page's file upload could not have worked: it read `uploadURL`, but the
  server sends `uploadUrl` and `storagePath`. Unit and job uploads now share one helper.
- The EQ2 endpoints did not cover three things the pages need. Added: history
  search (`q`), `meterUnits` in `/counts`, and the job's finishing `reading`.

## Choices where the slice was silent

- The header reads "Equipment" on every page of the section, as in the mockup.
- As in the mockup, tapping an "Up next" job on the board puts it in the shop
  (admin and shop manager only). Opening it by link or from another page does not.
- "Cancel job" is on the job page, because the role table lets the shop cancel.
- From the shop, a picture is filed as a photo and anything else as an invoice.
  Office can attach only invoices, and cannot delete job photos.
- A finished job still takes the outside shop's name, total and invoice.
- "Don't know, treat as due now" dates the baseline one interval back. A task
  counted only by miles or hours needs a current reading first.
- Office is refused the Meter check and Parts pages. The API still lets office
  read them, as EQ1 decided.
- Known task and look-over names are translated for display. Text people typed,
  and custom task names, show as typed.

## Verification

- A browser run at 390px started, worked and finished a service job against the
  real `/api/shop` routes on Development, using a throwaway company that was then
  deleted. No page errors and no sideways page scroll, there or on the other shop
  pages. Sign-in was simulated and other app calls were answered with stand-ins.
  Images are in `assets/`.
- Rendered tests in English and Spanish, with rail, route, search and page-name
  checks: `pages/shop/ShopPages.rendered.test.tsx`.
- Uploads through the running API and real storage, with throwaway users that
  were then removed: unit files, shop job photos and office invoices save and
  open. An office photo, a job from another unit and an office delete of a job
  photo are refused.
- Shop API, equipment patch and service math tests: 46 pass, 1 skipped.
- Full CRM suite: 52 tests in 19 files fail. The same 52 fail on the untouched code.
- Typecheck matches the baseline: API 592 and CRM 207 existing errors.
  The API production build succeeds.

## Left open

- Log a problem on the shop home arrives with EQ4, which builds that page.
  The dialog is ready to reuse.
- The old equipment tickets and their buttons stay until EQ4.
- Uploads without a job behave as before: the file route does not check that the
  unit belongs to the active company, or where the stored object came from.
