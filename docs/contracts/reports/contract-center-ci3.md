# CI3 — Contract page presentation

## Scope and safety

Implemented the supplied CI3 brief and approved final HTML mockup in the existing
Contract Center, on the integrated CI2 implementation. The attached Invoice Center
rules predate decision 17; the supplied CI3 brief governs this presentation slice.

No backend, billing projection/calculation, persistence, schema, migration,
production operation, real customer edit, QuickBooks request, email or publishing
was introduced or performed. Browser verification uses intercepted synthetic
responses rather than database fixtures or real accounts.

The approved typecheck acceptance criterion is **no new root errors**, not
unrelated TypeScript cleanup.

## Preflight and reuse

- Read the integrated CI2 report and actual `projectBilling` implementation.
  Its dated `nextBill` remains the sole input for both Billing and the new tile.
  It uses `companyDay`, excludes nonbillable outside-season obligations and
  compares the month-first billing date with today, not merely the month number.
- Confirmed the CI2 annual-preservation regression exists in
  `contractIntegrity.integration.test.ts`: explicit schedule → early end →
  unrelated PATCH → dates-only undo → unrelated PATCH. No API code was changed,
  so this presentation slice did not rerun database lifecycle operations.
- Captured the actual pre-edit post-CI2 root typecheck: 576 diagnostics.
- Retained `selectTerm`, hash normalization, dirty/discard/save guards, correction
  permissions/reason headers, all lifecycle dialogs and the existing confirm bar.

## Presentation delivered

- Compact outlined season selector directly below the breadcrumb; newest first,
  seasonal status tones, dates, annual price and the actual current-season marker.
  Current selection is the default, while explicit/legacy term deep links remain
  authoritative. Keyboard navigation supports arrows, Home, End and Escape.
- Lighter-nav header with white chips/controls and a seasonal line-colored bottom
  edge; the selected season supplies line/form/legal name/managing agent.
  Project contact remains in Contract details only.
- One contextual primary action: renewal only when due, or the existing
  sent-to-signed confirmation. PDF stays separate. Season contains existing
  Not renewing, End early, Change status and Merge/separate entry points with the
  specified descriptions and original capability/dirty guards.
- Non-current seasons disable both contextual and Season actions, including
  future drafts/sent seasons. PDF remains independently usable. Past seasons
  have the grey hatched band and rotated stamp; next/draft seasons are grey
  without hatching. The amber read-only strip precedes existing notices.
  Reasoned correction access stays in its original notice and does not unlock
  the disabled Season menu.
- Annual price includes annual fee subtext; full contract total remains for
  terms longer than twelve months. Next bill reuses CI2's exact dated total and
  names its participating lines. Season ends uses neutral/renewal-amber edging;
  applicable Snow remains. Monthly, Signed and standalone Fees tiles are removed.
- Documents uses fixed Kind/Ver./File/Date/action columns, date-only text,
  uploader beneath filename and outlined View. Coverage/source links, viewing
  and downloading remain available through their existing controls.
- Notes clamps to three lines and expands/collapses without losing full text.
  Overflow is remeasured on resizing. Scope rows expose quantity/unit/month dots
  and expandable contract wording; its editor is unchanged.
- `contractTone.ts` owns semantic tones, header colors and shared tint/wash
  helpers. CI2 Billing reuses these for line swatches, stacked bars, headers,
  invoice chips, fees, zebra rows and year totals. White header overrides are
  scoped to the contract band, preserving badges on other pages.
- Phone layout uses a full-width selector, wrapped header controls, two tile
  columns and internally scrolling wide tables. Header transitions honor
  reduced motion. New presentation wording is supplied in English and Spanish.

## Verification

Evidence logs are retained under ignored `generated-artifacts/ci3/`.

| Check | Result |
| --- | --- |
| Existing Contract Center package suite | 16 files, 169 passed |
| Expanded affected projection/rendered batch | 11 files, all 136 cases passed across the batch and focused rerun |
| New CI3 rendered coverage | 11 cases passed |
| Final post-layout-fix presentation/widgets run | 2 files, 41 passed |
| Root `pnpm run typecheck` before/after | 576 diagnostics both times; normalized file/code/message multiset unchanged |
| Additional standalone CRM typecheck | 183 existing diagnostics; no newly introduced error in changed application files |
| Transformed-module smoke checks | Root and ContractPage/SeasonSelector/ContractWidgets/BillingSection returned HTTP 200 |
| Whitespace check | `git diff --check` passed |

Counts overlap; do not add the rows. The first expanded run caught a missing
presentation import, then the final batch caught a missing `fireEvent` import
in an updated test. Both were fixed; the affected nine-case file passed on its
focused rerun and in the full 169-case suite.

The standalone CRM diagnostic in changed `SeasonDocuments` is the pre-existing
unsupported `variant="link"` on the source-season control, verified in the
predecessor source. It was intentionally not changed as unrelated cleanup.
Root checks stop on the existing API diagnostics; the additional leaf check
was therefore also inspected for changed-file errors.

Rendered coverage includes current default/deep links, newest-first selector and
keyboard navigation, selected-season line/form, renewal/sent actions, status
confirmation payload, disabled past/future actions, PDF availability, separate
correction access, Back to current/selector dirty guards, next-bill date
boundaries/fee totals, document columns/date/uploader, Notes/Scope expansion and
tone/reduced-motion rules. Existing CI1 correction, non-renewal and early-ending
rendered checks remain passing through the moved menu.

## Browser evidence

One synthetic-response browser pass, followed by focused confirmation of its
layout fixes, passed. All API requests were intercepted, with **zero attempted
mutations and zero escaped real API calls**. No account or customer record was
created or edited.

Verified current/default selection, selector order and Escape focus, exact band
color, participating next-bill lines/total, expanded Billing, Notes and Scope,
past/future stamps and disabled actions, independently enabled PDF, correction
dialog access/cancel and unsaved-PO Keep editing/Discard navigation. A
renewal-due/sent mock confirmed only the Renew primary action appears, together
with the amber Season-ends edge. The rendered suite separately confirms the
sent-to-signed primary action and its existing confirmation/request.

The browser found a desktop Documents layout that required unnecessary
horizontal scrolling. Narrower fixed columns and stacked View/Download fixed
that. It also found an outer workspace scrollbar at 360px even though document
root widths fit: an absolutely positioned screen-reader-only Actions label
escaped the table scroller. An `aria-label` on the column header retains its
accessible name without an escaping element.

Final measurements:

- **360px, light and dark:** workspace `main.scrollWidth === main.clientWidth`
  (345px), `html`/`body` widths 360px, selector and content widths both 297px
  after padding/vertical scrollbar. Two tile columns. PDF/Season share a row
  beneath the title. Only the intended Billing/Documents/Scope wrappers scroll.
- **1280px Documents:** table 429px inside its 431px wrapper; no horizontal
  scrolling is needed. Date, View and Download are all inside the visible box.
  Long filenames wrap in full rather than being clipped.
- **Reduced motion:** header transition `none`; bottom-edge span is 4px and
  green on the landscape fixture; Billing opens/closes without animation.
- Dark mode was applied through the existing theme class/storage rather than
  opening the mobile sidebar's theme toggle. That unchanged toggle was not tested.

Inspected screenshots under `generated-artifacts/ci3/`:

- `desktop-current-default.png`
- `desktop-selector-open-default.png`
- `desktop-current-billing-expanded.png`
- `desktop-past-season.png`
- `desktop-past-correction-dialog.png`
- `desktop-future-season.png`
- `desktop-dirty-guard-back.png`
- `desktop-current-renewal-due-sent.png`
- `desktop-documents-final.png`
- `narrow-360-light-final.png`
- `narrow-360-dark-final.png`

Earlier `*-fixed.png`/non-final narrow and Documents images retain evidence of
the intermediate issues; the final images and measurements supersede them.
The unsigned screenshot tool could not capture the protected route (capture
timeout); authenticated synthetic-browser evidence above is authoritative.

## Changed files

Application: `ContractPage.tsx`, `ContractBadges.tsx`, `ContractWidgets.tsx`,
`SeasonDocuments.tsx`, `BillingSection.tsx`, new `SeasonSelector.tsx` and
`contractTone.ts`, and the English/Spanish locales.

Tests: new `ContractPresentation.rendered.test.tsx`; updated ContractWidgets,
ContractBilling, ContractCenter, PastSeasonCorrection, NonRenewal and
BillingIntegrity rendered suites for the moved controls and replacement tiles.

Handoff: this report and the existing responsive-verification memory (outer
workspace scrollers must be measured, not just the document root).

## Handoff boundaries

- CI2 data ownership, invoice claims, charge mutations, retained obligation IDs,
  annual commercial values and Billing editor/focus behavior are unchanged.
- The shared tone mapping supports `paid` invoice presentations. CI2's existing
  invoice reference still supplies the invoice's lifecycle `status`; this slice
  does not introduce a QuickBooks payment-state projection.
- No new schema or migration must be carried forward.
- Nothing was published.
