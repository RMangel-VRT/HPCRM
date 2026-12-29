# SG2: storm guide per property — handoff

Snow → Storm guide (`/dashboard/snow/guide`, admin and office). Each property gets standard
hours and ice melt by snowfall for full service and light visits, suggested from past storms
and approved by the office. A guide never sets a bill; no billing line, term or invoice changes.

## Changed

- Migration `.migration-backup/migrations/0138_snow_guides.sql`: `snow_guides`,
  `snow_guide_standards`, `snow_billing_settings.guide_tolerance_pct`
- Shared definitions, suggestions and pricing: `lib/db/src/snowGuideContracts.ts`
- API: `services/snowGuides.ts`, `routes/snowGuide.ts`; tolerance added to billing settings
- `findGoverningSnowTerm` moved to `lib/customerContractSummary.ts` (billing and guide share it)
- `loadSnowHistory` rows now carry `eventId` for CRM storms, for the storm page link
- Web: `pages/SnowGuide.tsx`, `pages/SnowGuideProperty.tsx`, `components/snow/GuideChart.tsx`,
  Snow rail, routes, `en.ts`, `es.ts`
- OpenAPI, generated clients, ownership map

## For SG3

`readSnowGuide(company, season, customer, date)` and `readSnowGuideList(company, season, date)`
take the storm's date for term selection and holiday pricing. Use `priceGuide`,
`cellQuantities` and `hasGuide`. The tolerance is stored but nothing reads it yet.

## Where the written plan and the code differ, and choices made

- The mockup is not in the repository. Screens follow the written requirements.
- 20% tolerance, three storms, the 40% cutoff and holding for the season are **not yet
  confirmed by Randy**.
- `?season=` is not declared as a parameter on the property endpoints in OpenAPI: the generator
  exports two clashing names when an operation has both path and query parameters.
- The 75th percentile interpolates between the two nearest storms.
- "Covered in the season": a governing snow term today (kept inside the season's dates), at the
  season's start, or starting later in the season. Without a supplied date, prices use today kept
  inside the season, moved forward off a holiday.
- "Last season" is the property's latest earlier season with an **approved** guide.
- The list shows prices only for saved guides (draft or approved), not for suggestions.
- "Needs approval" is every property without an approved guide, including "Not set".
  "Not enough history" means no level and band has three storms.
- "History suggests a change" also appears when the suggestion has work the approved guide
  leaves blank.
- A save that changes nothing leaves the approval as it was. Approving needs a value above 0.
- A standard's source is decided by the server: equal to the current suggestion is `history`;
  unchanged from the saved or last season's value keeps that source; anything else is `manual`.
- A property with no hourly rates (flat rate or no contract) has no chart, only the storm table.

## Verification

- `snowGuideMath.test.ts` and `snowGuide.integration.test.ts`: 23 pass.
- `SnowGuide.rendered.test.tsx`: 4 pass.
- CRM snow tests before adding the new file: 87 of 90. The three failures (snowSB2, snowSB3,
  snowSB5) are the ones SG1 recorded on its starting commit.
- API snow tests, run serially (22 files, including the new ones): 200 of 201 passed. The one failure
  was an SG1 exact-match assertion that lacked the new `eventId`; updated, and that file then passed.
- Typecheck: library build passes. Root `pnpm run typecheck` already failed before this task
  (584 API errors, 208 CRM errors); the counts are unchanged.
- Schema drift, required extensions and declaration parity pass against Development.
- Screens were rendered from the running web app with intercepted sample data, not a real
  sign-in: [list](assets/sg2-list.jpg), [property](assets/sg2-property.jpg),
  [narrow](assets/sg2-property-mobile.jpg).
- Nothing published; no production writes.

## Owner check after release

Compare full service, 2–4" with the table in the SG2 requirements (Legends at Hunter's Glen,
Hyland Village, Villas at the Boulders). Values can move a little once matches are confirmed.
