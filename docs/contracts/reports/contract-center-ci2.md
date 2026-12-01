# CI2 — Contract Billing section and charge changes

## Scope and safety

Implemented the supplied CI2 brief and the Billing-only portion of the approved HTML mockup.
The attached Invoice Center rules stop before decision 16; the supplied CI2 brief governs the
charge addition. The approved annual-value preservation refinement is included.

No schema changes or migration files were introduced. No publishing, production database
queries/writes, real-customer corrections, QuickBooks writes, email or external delivery was
performed. Database checks use disposable Development companies and fixture accounts only.
The existing API's normal startup completed; this work adds no startup migration or backfill.

Header, season picker, at-a-glance tiles, Documents, Contract details, Scope, Rates and History
remain outside the CI2 redesign. CI3 remains the planned downstream presentation slice.

## Behavior and ownership

- Explicit-season PATCH preserves stored annual commercial value when neither dates nor snow
  pricing change. Early ending and dates-only undo do not recreate payment obligations.
  Intentional payment/charge edits retain the established first-twelve-month non-fee annual rule.
- Detail billing rows expose `invoice: { id, number, status } | null`, projected through the live
  `term_billing_month` source claim and a same-company draft/issued invoice. Numbers use the
  existing formatter. Void/cancelled/non-live claims do not appear. A shared claim reader serves
  detail, charge guards and identity-preserving payment replacement; invoices remain the owner.
- Add, End and Change are company-serialized transactions using the existing term/agreement lock
  protocol and shared payment replacement. Existing admin/office access, editable-season rules
  and reasoned admin past-season corrections remain authoritative.
- Inputs are strict: trimmed component, canonical month-first dates, bounded nonnegative integer
  cents, integer unit counts, mutually exclusive amount-mode fields and a 5–500-character reason.
  Even weekly spreading uses BigInt half-up rounding; actual-week spreading counts Mondays.
- Add rejects any live-invoiced month in its entire range, even when claimed by another component,
  plus duplicate component/months and conflicting fee classifications. End/Change reject affected
  claims even when a requested amount happens to match. CI1 seasonal/customer collisions remain
  enforced by the common writer. A monthly-run race shares the company gate.
- Each operation writes one attributed history event, converts the schedule to explicit, clears
  its pattern and returns `{ term, firstChangedMonth }`. Retained rows keep their IDs and values.
  Unchanged excluded legacy rows survive a charge edit without being legitimized or billed.
  Snow T&M allows fees and continues to reject non-fee scheduled payments.

## Frontend

Billing is full-width between the existing tiles and panel grid; the old Billing card is removed.
Its header contains an accessible outlined collapse control, next bill with line amounts,
primary Add charge and outlined Edit schedule.

Open state defaults to collapsed and is stored per user/browser with guarded storage access.
Editing, successful charge saves and billing-month hashes open it. Navigation selects the proper
contract year, focuses/highlights the row and respects reduced motion. Existing editor, dirty
guards, snow fields, corrections and confirmed pattern restoration are retained.

The expanded body contains This season, Monthly totals and the captioned Month by month table.
Annual pattern figures are not truncated to short-season dated obligations. Longer seasons have
contract-year controls and year totals. Legacy excluded months remain labelled outside/not billed.
Authorized pre-start rows retain their distinct billable status. Mixed maintenance/snow months
can show both invoice families, deduplicating a shared invoice across component lines.
Past unclaimed months say “No CRM invoice”; other unclaimed months say “Not billed yet”.
Snow-only T&M without payment rows says “Billed per storm (time and materials)”; fee rows still work.

All three dialogs use the existing request layer/company/correction headers, visible controls,
live previews and retained server errors. Add suggestions are company-scoped and cached by company
and user. Invoiced options are disabled; an invoiced interior month invalidates the entire range.
Change previews count actual existing charge months, not gaps in seasonal components. Successful
saves refetch the owner, invalidate affected projections, open Billing and focus the changed month.
New user-facing strings are supplied in English and Spanish.

## API contract

Existing Contract Center endpoints remain on their existing hand-written request/type layer;
this slice does not replace that layer or introduce an unrelated generated-client migration.

| Method/path | Body/result |
| --- | --- |
| `GET /api/contract-center/charge-components` | Distinct same-company component names as `string[]`; private/no-store |
| `POST /api/contract-center/terms/:termId/charges` | `{ component, fee?, mode, amountCents? , units?, rateCents?, spread?, fromMonth, throughMonth, reason }` |
| `POST /api/contract-center/terms/:termId/charges/end` | `{ component, lastMonth, reason }` |
| `POST /api/contract-center/terms/:termId/charges/change` | `{ component, fromMonth, mode, amountCents?, units?, rateCents?, spread?, reason }` |

Flat mode requires only `amountCents`; weekly mode requires `units`, `rateCents` and
`spread: "even" | "weeks"`. Months accept `YYYY-MM` or `YYYY-MM-01` and normalize to the latter.
Mutations require the captured `X-Company-Id`. Existing past-season correction headers apply.
Success is 201 for Add, 200 for End/Change, with `{ term, firstChangedMonth }`.

## Verification

Evidence logs are retained in ignored `generated-artifacts/ci2/`.

| Check | Result |
| --- | --- |
| Pre-implementation root typecheck | 576 existing diagnostics |
| Final root typecheck | 576 diagnostics; normalized full-message multiset unchanged, no added or removed diagnostics |
| Service/lifecycle/Copy/charge unit batch | 4 matched files, 209 passed |
| Initial real-DB batch | CI1, charge and schedule-identity suites passed; monthly-run suite had four five-second timeouts under parallel load |
| Serial charge/monthly-run batch | 2 files, all 37 passed with 60-second test/hook limits; includes concurrent add/add and add/monthly-claim races |
| CI1 endpoint suite | All 15 passed, including new explicit → early end → unrelated correction PATCH → dates-only undo → unrelated PATCH regression |
| Monthly schedule identity suite | Passed in the initial real-DB batch |
| Existing Contract Center frontend batch | 168/169 initially; unchanged New Contract test file passed all 27 cases on isolated rerun |
| Final Billing/integrity/projection/widgets batch | 4 files, all 62 passed |
| Standalone CRM typecheck | 183 pre-existing diagnostics, none in changed files; root before/after comparison is the approved acceptance check |
| API production-style bundle and Development startup | Passed |
| Whitespace/conflict check | `git diff --check` passed |

Counts overlap and must not be added together. The first real-DB batch was 48 passed / 4 timed
out across 52 tests; no assertion failed. The serial rerun resolved all four timeouts without
production behavior or monthly-run code changes. The New Contract parallel timing failure was
also resolved by an isolated rerun, with no unrelated test/application edits.

The new tests cover integer calculations, actual Mondays, strict validation, annual/fee
separation, retained identities, attributed history, billed-range refusals, company/role isolation,
corrections, CI1 collisions, concurrent operations, excluded rows, snow fees, invoice joins,
storage failure, year/hash/bar navigation, sparse previews and mutation error retention.

The signed-in browser journey passed once on a disposable account: collapsed/persisted Billing,
Add ($65 × 21 months), Change ($80 from March), End after June, unchanged annual price and
unrelated Grounds rows, retained IDs, one history event per operation, post-save focus, second-year
anchor/bar navigation and desktop/narrow layouts. Fixture account/company/customer/agreement and
temporary credential/script files were removed, with zero remaining fixture records confirmed.
Screenshots: `generated-artifacts/ci2/billing-desktop-2027-11.png` and
`generated-artifacts/ci2/billing-narrow-2027-11.png`. The screenshots were inspected.

Browser limitations: invoiced-month disabled controls are covered by rendered tests and real
endpoint guards, not a seeded browser invoice. The fixture's pre-existing Contracted Services PDF
target lookup returned 404 for a draft; that unrelated PDF workflow was not changed. Bar clicks
focus/scroll without rewriting the hash, as allowed by CI2.

After the browser pass, a pure next-bill correction made “on or after today” compare the actual
month-first bill date rather than treating an already-past first of the current month as next.
Focused projection/rendered tests cover this boundary and reduced-motion scrolling; no changed
charge flow warranted another browser pass.

Final proxy smoke checks returned CRM 200, transformed Billing/projection modules 200 and
unsigned component suggestions 401. No migration/schema validation step was needed because
there is no schema change. No scope was deferred; CI3 already covers the planned downstream
presentation work, so no overlapping follow-up was proposed.

## CI3 integration points

- `billingProjection.ts` exports the pure `projectBilling(term, companyDay)` projection.
  `nextBill` is shared presentation input for CI3's eventual tile; use Colorado `companyDay`,
  not the host/browser calendar. It excludes legacy nonbillable rows and supports both MA/SN claims.
- `ProjectionMonth.invoices` contains all distinct live invoices for a month;
  `invoice` is the first reference for compatibility. No invoice identity is stored on payment rows.
- Keep `BillingSection`, the original editor slot, correction-header allowlist and post-save
  first-changed-month focus intact while changing the surrounding page in CI3.
- Keep contract annual value, annual fees and full-term totals separate. A shortened explicit
  schedule is not authority to change signed commercial value on an unrelated term edit.
- No new schema or migration needs to be carried into CI3.

## Changed files

API:
`contractCenterLifecycle.ts`, `contractCenterPersistence.ts`, new `contractCharges.ts`,
`contractCharges.test.ts`, `contractCharges.integration.test.ts`,
and `contractIntegrity.integration.test.ts`.

CRM:
`ContractPage.tsx`, `contractTypes.ts`, `PastSeasonCorrection.tsx`,
new `BillingSection.tsx`, `ChargeDialog.tsx`, `billingProjection.ts`,
`billingProjection.test.ts`, `ContractBillingSection.rendered.test.tsx`,
updated `ContractWidgets.rendered.test.tsx`, and English/Spanish locale files.

Handoff:
this report and the existing contract-payment decision memory.
