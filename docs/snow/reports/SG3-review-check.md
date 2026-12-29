# SG3: check each storm bill against the guide — handoff

Review (storm step 3) now compares each time-and-materials property's bill with its approved
guide. A bill above or below the range needs a reason before invoicing. No billing quantity,
rate, line or total is changed by anything here.

## Changed

- Migration `.migration-backup/migrations/0139_snow_guide_checks.sql`: `snow_guide_checks`
  (applied to Development only)
- Shared reasons, sentence, input and DTO: `lib/db/src/snowGuideContracts.ts`; schema table
- API: new `services/snowGuideCheck.ts` (comparison); `services/snowBilling.ts` (review fields,
  save action, invoice block, frozen values, memo sentence); `routes/snowBilling.ts`
  (`PUT /api/snow-events/:id/billing/guide-check/:customerId`)
- `services/snowStormWeather.ts`: rewording a storm summary keeps the guide sentence on the draft
- `loadSnowHistory` accepts the caller's database connection
- Web: new `components/snow/SnowGuideStrip.tsx`; `StormReviewPanel.tsx`, `lib/snowRun.ts`,
  `en.ts`, `es.ts`
- OpenAPI, generated clients, ownership map

## Where the written plan and the code differ, and choices made

- The mockup is not in the repository. The screen follows the written requirements.
- The table has one column the plan did not list, `reason_direction`. Without it there is no way
  to know a reason was given for "above" when the bill is now "below". A reason for the other
  direction is ignored on read, and cleared when the change comes from a Review edit, rebuild,
  date change or guide-check save. A change made elsewhere (guide, tolerance, weather) only
  hides it until the direction returns.
- Snowfall falls back to `trigger_inches`, as written. The storm's editable total
  (`reported_total_inches`) is not used, as noted in SG1.
- A guide's saved cutoff is used even when the property has no past shoveling; SG2's analysis
  alone would return no cutoff there.
- No guide row is shown when there is no approved guide, all work lines are unticked, a rate is
  missing (bill or guide price), or hours are missing.
- "Other" can be saved before its note is typed; invoicing stays blocked until there is a note.
- Invoiced properties show the values frozen with the draft, read-only. Those invoiced without a
  guide show nothing.
- "From N past storms" is the storm count stored on the guide's standards; hand-typed standards
  have none, so only the band is shown.
- The guide link is shown to admin and office only, matching the guide pages.
- The sentence is added after the storm summary as a separate paragraph. The QuickBooks memo
  limit is unchanged, so a very long summary can cut the sentence in QuickBooks. The PDF prints
  the whole memo.

## Verification

- `snowSG3.integration.test.ts`: 11 pass.
- `SnowGuideStrip.rendered.test.tsx`: 5 pass.
- CRM snow tests: 73 of 76. The three failures (snowSB2, snowSB3, snowSB5) also fail on an
  untouched copy of the starting commit.
- API snow tests, run one file at a time: 212 of 212 pass (23 files, including the new one).
- Typecheck: library build passes. Root `pnpm run typecheck` fails with the same 584 API errors
  as the starting commit, and the CRM has the same 208. None are new.
- Schema drift and declaration parity pass against Development.
- Screens were rendered from the running web app with intercepted sample data, not a real
  sign-in: [review](assets/sg3-review.png), [totals](assets/sg3-total.png).
- Nothing published; no production writes.
