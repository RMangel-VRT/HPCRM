# EQ6: Costs and the replacement plan

Two report pages under a new **Reports** rail section, for admin, office and the
shop manager. No schema change. Nothing was published or written to Production.

## Changed files

- API: `services/equipmentOffice.ts` (cost report, replacement plan, badge
  count), `routes/equipmentOffice.ts` (`GET /api/equipment-costs`,
  `GET /api/equipment-replacement`), `routes/shop.ts` (`replacementsDue`).
- Shared: `lib/db/src/equipmentReports.ts` (range choices).
- CRM, new: `pages/equipment/EquipmentCosts.tsx`, `EquipmentReplacement.tsx`.
- CRM, changed: `App.tsx`, `EquipmentRail`, `lib/shop.ts`,
  `lib/equipmentOffice.ts`, `components/equipment/office/bits.tsx`,
  `searchPages.ts`, `EquipmentOverview`, `EquipmentDetail`, `en.ts`, `es.ts`.
- `docs/ownership/data-ownership-map.md`.

## What the audit found

EQ5 had already built the cost and suggestion calculations and their boundary
tests, the server's decision write and its role rules. They matched the slice,
so both pages reuse them through the one server function (`readFigures`).

## Choices where the slice was silent

- "Replace" is worded as in the mockup, "Replace in 2027": the year after the
  decision was made. The unit page now uses the same words for the decision.
- Costs lists any unit with cost **or** days down in the range, so the downtime
  total is complete. Retired units are marked.
- The type filter changes the headline, bars, table and CSV together.
- On the Overview, "Spent in 12 months" opens Costs, and each replacement item
  now has **Decide**, which opens the Replacement plan.
- The replacement table stays as labelled stacks below 1280px; six columns did
  not fit a small laptop beside both sidebars.

## Acceptance

| Item | Evidence |
| --- | --- |
| Exactly 15%, 30%, 10 days and expected age | `equipmentReports.test.ts` |
| Overview total, Costs headline and row sum match | `equipmentOffice.integration.test.ts` (Overview and rows), `EquipmentOffice.rendered.test.tsx` (headline) |
| A late-evening Colorado finish lands in the right day and year | `equipmentOffice.integration.test.ts` |
| A copied old ticket counts its old total once | same file (copy run twice) |
| Only the office decides; the decision never changes the suggestion | same file and the rendered test |

## Tests

- Real PostgreSQL and unit tests: `equipmentReports`, `equipmentService`,
  `equipmentOffice.integration`, `shop.integration`, `shopJobs.integration` and
  `legacyEquipmentCutover` passed. One `shop.integration` test timed out at 5s
  when run alongside the others and passed on its own.
- CRM: the equipment, shop, navigation and search test folders pass, in English
  and Spanish. The full CRM and API suites were not run.
- Typecheck: CRM 208 errors, the same count as the starting code. API 584, the
  count EQ5 reported, after rebuilding the shared library declarations. No new
  errors in the changed files.

## Browser check

The real CRM dev server with every `/api` request answered by sample data and
writes refused (`assets/eq6-*.jpg`), at 390px, 1024px and 1280px. It proves
layout and wording, not server behaviour. No page scrolls sideways; the section
tab strip scrolls on phones, as before.

No one has tried these pages signed in against real data.
