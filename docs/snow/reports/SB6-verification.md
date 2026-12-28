# SB6: Several services per property

Code only. No migration, publish or production write.

## Changed

- Shared rule (`unrecordedServices`), inputs and actions: `lib/db/src/snowRunContracts.ts`
- API: `services/snowRuns.ts`, `services/snowBilling.ts`, `routes/snowBilling.ts`
- Contract: `lib/api-spec/openapi.yaml` and regenerated clients
- Web: add dialog, property card, Done servicing, Review, `en.ts`, `es.ts`, `lib/snowRun.ts`
- Tests: `snowSB6.integration.test.ts`, `snowSB6.rendered.test.tsx`; `snowSB1.rendered.test.tsx`
  now adds the ice melt service before typing pounds

## Results

- API snow tests plus `customerSnowWrite`, one file at a time: 18 files, 138 tests passed.
  In parallel, `snowSB1.integration` can deadlock because it applies migration SQL while
  other files query. Some slow tests also pass the default 5 second timeout.
- Web snow tests: 3 fail (`snowSB2`, `snowSB3`, `snowSB5` rendered) and fail the same way
  on an untouched copy of the previous commit. The rest pass.
- `pnpm run typecheck` does **not** pass, before or after this change: 584 API and 208 web
  errors, with no new ones. Libraries, mobile, mockup sandbox and scripts pass.
- `snowBillingPricing` library tests passed.
- Step 2, the add dialog and Review were viewed in the running web app with intercepted
  sample API responses (no sign-in, no data written).

## Where the plan and the code differed, and choices made

- The mockup the plan refers to is not in the repository.
- `missingServices` entries also carry `onlyService`, so Review can hide "We didn't do this".
- Dropping a service on Review also re-syncs Affected Properties.
- The `services` action treats saved work and pounds as current services, so a card row
  that exists only because of saved data can be kept or removed.
- In the dialog, the billing-line list follows the numbers typed for ice melt. It cannot
  see contract pricing, so it also appears for flat-rate and uncontracted properties.
- Review does not save a suggested ice melt hour when only pounds were typed.
- Pounds on a stop without ice melt are entered by adding the ice melt service first.

## Known limit

Raising the storm depth on a run-sheet storm rebuilds from the snow plan, so a service
removed from a planned stop can come back. It then shows "Needs hours".
