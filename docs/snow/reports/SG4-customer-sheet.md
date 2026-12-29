# SG4: "What to expect this winter" customer sheet — handoff

Storm guide property pages now have Customer sheet Preview and Download; approved rows on the
guide list have Download. The sheet is one Letter page made fresh from the approved guide and
current contract rates. Nothing is stored and no bill changes.

## Changed

- API: `GET /api/snow/guide/:customerId/customer-sheet?season=&download=` in `routes/snowGuide.ts`;
  new `services/snowCustomerSheet.ts` and `services/documents/snowCustomerSheet.ts`
- `services/snowGuides.ts`: guide list and property responses carry `sheetBlock`, the one rule
  for why a sheet isn't available (`no_contract`, `flat_rate`, `not_approved`, `no_price`)
- Web: new `components/snow/SnowCustomerSheet.tsx`; `SnowGuide.tsx`, `SnowGuideProperty.tsx`,
  `en.ts`, `es.ts`
- OpenAPI, generated clients, `lib/api-zod/src/index.ts` (the usual path/query name clash)
- No migration and no new tables, so no ownership-map row

## Where the written plan and the code differ, and choices made

- Access: the plan says "billing access". The endpoint uses the guide pages' gates (billing
  access and admin or office), so a billing-tagged field role can't open it.
- A missing rate blocks the sheet only when it leaves **nothing** priced. A single cell that
  can't be priced prints "Varies" beside the priced ones; the guide page shows "Missing rate".
- "Hand-entered" means any saved standard the server marked `manual`. The count is also left
  out if the property has no storms in history now.
- The address is the property's own address, not the contract's project address.
- Prices use the same date as the guide page: today kept inside the season, moved off a holiday.
- The page is in English only, like the other customer documents.
- On the list, Download sits under the status badge; a new column did not fit at laptop width.
- The property page sheet reflects the saved guide, not unsaved edits on screen.
- Customer names have no length limit; one page was checked up to 200 characters.

## Verification

- `snowCustomerSheet.render.test.ts` and `snowSG4.integration.test.ts`: 11 pass.
- `SnowGuide.rendered.test.tsx`: 6 pass.
- CRM snow tests: 98 of 101. The failures are snowSB2, snowSB3 and snowSB5, recorded by SG1–SG3.
- API snow tests, run one file at a time: 223 of 223 pass (25 files, including the two new ones).
  An earlier run was cut off partway and appears to have left one pair of synthetic SN4 test
  companies (created 18:41) in Development.
- Typecheck: library build passes. Root `pnpm run typecheck` still fails with the same 584 API
  errors and 208 CRM errors as SG2 and SG3 recorded; none are in this task's files.
- Screens were rendered from the running web app with intercepted sample data, not a real
  sign-in: [list](assets/sg4-list.png), [property](assets/sg4-property.png),
  [unavailable, narrow](assets/sg4-unavailable-narrow.png).
- Rendered pages: [full](assets/sg4-full.png), [with gaps](assets/sg4-gaps.png).
- Nothing published; no production writes.
