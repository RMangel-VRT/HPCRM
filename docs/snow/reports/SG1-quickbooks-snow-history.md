# SG1: QuickBooks snow history — handoff

Snow → Billing history (`/dashboard/snow/history`, admin and office). An admin loads past
snow invoices from QuickBooks; storms are rebuilt from NOAA snowfall and matched; the office
settles the unclear ones. History is reference only and creates no storms, invoices or
billing lines. QuickBooks is only read (GET).

## Where it is

- Migration `.migration-backup/migrations/0137_snow_history.sql` (five new tables, no data statements)
- Shared definitions `lib/db/src/snowGuideContracts.ts` (bands, service levels, work measures)
- `services/snowHistoryImport.ts`: import, storm rebuild, matching, background run
- `services/snowHistory.ts`: `loadSnowHistory` (what SG2 reads), page reads, office choices
- `routes/snowHistory.ts`, page `pages/SnowHistory.tsx`, ownership map rows

## Where the written plan and the code differ, and choices made

- The daily snowfall reader returns at most 60 days per call and searches a small box by
  default. Both confirmed; the import asks in pieces and passes a 25-mile box.
- The storm page keeps an editable total (`reportedTotalInches`). As written, the CRM
  fallback snowfall is `trigger_inches`, not that total.
- "From the CRM's first storm on" is read as the company's earliest `snow_events` row of any
  status. QuickBooks storms from that date on are not returned by `loadSnowHistory`
  (they stay on the page). A test or draft storm therefore moves the cut-off.
- An invoice voided to zero, or stripped of its snow lines, after import stays as it was.
  Use **Leave out**.
- As written, only confirmed or left-out invoices can be reopened. An automatic match has no
  correction control on the page (the endpoint accepts one).
- By-winter totals include left-out invoices, to compare with the QuickBooks report. Each
  unlinked QuickBooks customer counts as one property.
- `quantity` and `rate_cents` are empty when QuickBooks does not state them.
- A NOAA piece of 14 days or more with no observer report counts as a failed read.
- A load whose heartbeat stops (server restart) reads as failed after about a minute.

## Verification

- New tests: `snowHistoryImport.test.ts` and `snowHistory.integration.test.ts`, with
  fake QuickBooks and NOAA replies.
- Existing snow tests: API 178 of 178 pass. CRM 87 of 90; the three failures (snowSB2, snowSB3,
  snowSB5 rendered tests) fail the same way on the starting commit.
- Schema drift and declaration parity pass against Development.
- Root `pnpm run typecheck` **fails on the starting commit** (API server and CRM packages).
  Comparing with a clean copy of that commit found no new errors; library build passes.
- The page was rendered in Chromium with intercepted fixture data, not a real sign-in.
- Not run against real QuickBooks or NOAA. Nothing published; no production writes.

## Owner check after release

Load winters 2021–22 onward, then compare **By winter** with the figures in the SG1
requirements (small differences are expected).
