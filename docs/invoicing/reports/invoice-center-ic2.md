# Invoice Center IC2 verification report

## Scope and safety

This slice adds the company-flagged invoicing hub and standalone draft editor to the
existing CRM. Legacy billing, Invoice tickets, Mark invoiced, stranded jobs, pending
invoices, C3, the sidebar and My Tickets remain in place. The company flag is not
enabled for real customers.

No publishing, production database operations, QuickBooks invoice/customer writes,
email sending, payments, monthly runs, job/estimate feeders, revisions or statements
are part of this work. The following slices remain separate.

## Data and ownership

- New, additive migration: `0097_invoice_draft_editor.sql`. No historical migration
  was edited. Both prefix checks now accept MA, SN and PR under new names; the
  migration removes all historical prefix-check names, including extra checks that
  would otherwise continue rejecting PR.
- Discounts reuse the existing estimate wire schema and exact percentage/currency
  conversion. The estimate discount and largest-remainder helpers are exported,
  without behavior changes. Invoice arithmetic is integer/BigInt: gross subtotal,
  labor discount, total discount, then the separate subtotal before tax.
- Discount pairing checks explicitly reject invalid NULL combinations and orphan
  labels. Computed amounts and captured rates cannot be negative. The guarded
  discount-free draft backfill cannot overwrite later discounted totals on rerun.
- The explicit 30-combination category/prefix matrix replaces category-derived
  prefix selection. New manual invoices default to PR; fees are eligible for every
  prefix.
- Manual work-location text belongs to the invoice. Property address is the fallback.
  Captured rate, original resolved rate, unit, source and term are invoice snapshots;
  subsequent contract edits do not silently reprice a draft.
- `mutateDraft` remains the sole stored draft-money recomputation path;
  `setInvoiceStatus` remains the sole status/live transition path.

## Access and API

Invoice routes now permit admin, office and active billing-tagged users. Existing
authentication failures, access denials, `no-store`, company isolation and captured
`X-Company-Id` expectations are preserved.

`GET /api/invoices/feature` is access protected but does not require the flag.
Other invoice operations remain flag guarded. `GET /api/invoices/:id/labor-rates`
uses the current invoice customer and the existing governing-contract-first
resolver; it never revives a rate from an older term.

A `rateKey` create resolves inside the draft transaction. Client `rateCents` cannot
be supplied simultaneously. Unknown keys return `RATE_NOT_FOUND`; text-only rates
remain unpriced. Manual overrides preserve provenance and the original captured
resolved rate. Readiness has the existing four blockers and adds nonblocking
rate-difference, cap and no-labor warnings. Its zero-total check uses pre-tax total.

Lists batch line/count/readiness data instead of issuing a query per invoice.
Settings GET/PATCH also honor an optional captured-company expectation, preventing
a delayed feature-flag save from targeting the wrong active company.

## PDF compatibility

The shared invoice document renders escaped customer discount names, nonzero
discount rows, subtotal before tax and work-location fallback. Gross category
details remain unchanged. Deterministic undiscounted draft and issued HTML hashes
match the pre-change renderer exactly. The discounted fixture has its own golden
hash. The real Chromium integration extracts the discounted PDF text to verify
the visible figures and work location. Existing estimate discount golden tests
remain unchanged.

## Verification

### Migration and real database

Command:

```sh
pnpm --filter @workspace/scripts exec tsx src/verify-invoice-center.ts
```

The script runs a targeted, socket-only local PostgreSQL instance with an empty
environment and an explicit server-identity assertion. It builds the wider
declarations, recreates invoice foundation tables using the historical foundation
migration, adds legacy/extra prefix checks and applies the new migration twice.
It proves:

- Legacy discount-free draft totals backfill correctly.
- Discounted totals survive migration reruns.
- PR invoice and PR number-sequence inserts succeed.
- Old prefix checks are absent and both new check names are present.
- Ten invalid discount NULL/label combinations fail with PostgreSQL `23514`.
- The invoice service suites run against this disposable database, not production.

The local server is stopped and its temporary database removed in the script's
`finally` block. The strict migration runner also applied the one new migration
to Development, with the existing migration ledger retained.

### Baseline-relative checks

| Check | Original baseline | Final |
| --- | --- | --- |
| Focused API/math/document selection | 119 passing tests in 5 files | 224 passing tests in 9 files, including added coverage and unchanged estimate suites |
| Disposable PostgreSQL service suites | Not claimed as a pre-change baseline | 35/35 passing tests in 2 files |
| Shared-library declaration build | Passed | Passed after a forced declaration refresh |
| Scripts typecheck | Not separately recorded | Passed |
| API typecheck | 585 existing errors | 585 errors; no added or removed file/error-code combinations |
| CRM typecheck | 183 existing errors from isolated original source | 183 errors; no added or removed file/error-code combinations |
| Focused CRM, legacy billing and Settings verification | Legacy billing 36/36 | 152/152; includes legacy billing 36/36 and invoice/estimate/review coverage |
| Wider CRM suite | 1,727 passing, 77 failing assertions; 1 existing suite-load failure | 1,759 passing, 74 failing assertions; the same suite-load failure |

The root `pnpm run typecheck` baseline was captured before edits. The CRM baseline
was reproduced from a separate archive of the original commit, without new
untracked invoice files. An intermediate mixed-source count was discarded rather
than reported as an improvement. Both leaf checks remain failing because of the
existing errors; this report does **not** claim a clean project-wide typecheck.

The expanded API selection covers all 30 eligibility combinations, exact shared
discount conversion, estimate-equivalent rounding/caps/allocation, access and flag
behavior, every route's company isolation, unavailable renderer handling and
discounted/undiscounted rendering fixtures. Real-database coverage adds governing
term/card resolution, immutable snapshots, original-rate reset, recomputation,
the complete provenance source allowlist and nonnegative money checks.

The wider client result uses the latest result per file: one complete current run
plus the targeted post-fix run. The original-source comparison similarly combines
the full archive run with two suites rerun after restoring their unchanged shared
image assets. There are **no newly failing assertion names or newly load-failed
suites**. The three removed failures are Settings fixtures updated to use canonical
role/company context and the captured-company request header. The remaining
suite-load failure is the existing `TicketSchedulingPanel.companyDay.test.tsx`
translation mock, which lacks `initReactI18next`; it was not changed here.

The 152 focused checks include the unchanged 36-test billing selection, all new
editor/hub behavior, Spanish key parity/rendering, preserved estimate discount and
preview behavior, unknown Settings flags and a paused/offline Settings save that
must retain its originating company.

Full command output is retained under the ignored `generated-artifacts/ic2/`
directory. Both managed workflows were restarted after the coherent code changes
and came up successfully. Existing Browserslist, PostCSS and PostgreSQL SSL-mode
warnings remain unrelated to this work.

### Browser verification and screenshots

One complete browser journey ran in a synthetic Development company. Narrow
follow-ups finished the original cancellation check and verified the responsive
scrolling fix; no second broad journey was run.

- Created **PR-1001** through the dialog, with Project selected by default.
- Saved work label/details, date, PO and memo on blur.
- Added governing-contract general labor, **2 × $85 = $170**, and landscape
  materials, **3 × $20 = $60**.
- Applied **10% labor discount = $17**, then **$5 total discount**.
  Server detail, the UI and the actual PDF all showed **$230 gross / $208 pre-tax**.
- Changed the labor rate to $90, observed the original $85/reset label and
  nonblocking warning, then reset to the original captured $85.
- Verified actual PDF content at both widths, including work location, discounts,
  PO, memo and draft watermark.
- Created **PR-1002** separately. An empty cancellation reason sent no request.
  Cancelling with “Duplicate verification” retained PR-1002 and displayed the
  cancelled reason, disabled fields/actions and newest-first events.
- The readiness/activity rail stacks below the main column at 1041px. The left
  section navigation remains beside it, as on the existing rail layouts. Wide
  tables scroll inside their own cards; Amount and line actions remain reachable.
- No fatal application console errors occurred. The initial signed-out
  authentication probe returned its expected 401.
- Final measurements: at 1041px the main pane is **770/770px**
  scroll/client width, and at 1440px it is **1169/1169px**. Document width equals
  viewport width at both sizes. The line table's smaller viewport scrolls locally.
- After verification, the disposable company, invoices and login were removed.
  The generated credential file was deleted. No real company flag was changed.

Final application captures, at **1440×1000 and 1041×1000**, are under
`generated-artifacts/ic2/browser/`:

```text
ic2-1440-to-invoice.png
ic2-1440-drafts.png
ic2-1440-editor-add-labor-menu-open.png
ic2-1440-pdf-preview.png
ic2-1041-to-invoice.png
ic2-1041-drafts.png
ic2-1041-editor-add-labor-menu-open.png
ic2-1041-pdf-preview.png
```

The supplied interactive mockup was also captured in its five required states:
`reference-to-invoice.png`, `reference-drafts.png`, `reference-junipers.png`,
`reference-ash.png`, and `reference-labor-menu.png`. Those references and the eight
application captures are included in the downloadable visual report.
The final two menu-open captures use a second disposable visual fixture with the
same commercial values, prepared through the authenticated API only for those
screenshots. The complete drafting/PDF/cancellation journey was not repeated.

## Changed areas

- `lib/db/src/{invoiceContracts.ts,estimateMath.ts,schema/invoices.ts}`
- `.migration-backup/migrations/0097_invoice_draft_editor.sql`
- API invoice access/routes, transactional service, reads, math, rate/PDF integration,
  shared invoice document, captured-company guard and relevant tests
- CRM routing, Settings flag persistence, invoicing hub/editor components, shared PDF
  preview and discount row, English/Spanish strings and rendered tests
- Disposable database/browser-fixture scripts, API handoff and data-ownership map
- This verification report and the existing invoice-direction memory note

### Complete changed-file list

```text
.agents/memory/MEMORY.md
.agents/memory/invoice-center-direction.md
.agents/memory/isolated-baseline-checks.md
.migration-backup/migrations/0097_invoice_draft_editor.sql
artifacts/api-server/src/lib/capturedCompany.test.ts
artifacts/api-server/src/lib/capturedCompany.ts
artifacts/api-server/src/lib/invoiceAccess.ts
artifacts/api-server/src/routes/invoices.test.ts
artifacts/api-server/src/routes/invoices.ts
artifacts/api-server/src/routes/routes.ts
artifacts/api-server/src/services/documents/invoice.ts
artifacts/api-server/src/services/documents/invoiceModel.test.ts
artifacts/api-server/src/services/estimates.ts
artifacts/api-server/src/services/invoiceEditor.integration.test.ts
artifacts/api-server/src/services/invoiceMath.test.ts
artifacts/api-server/src/services/invoiceMath.ts
artifacts/api-server/src/services/invoicePdf.ts
artifacts/api-server/src/services/invoiceReads.ts
artifacts/api-server/src/services/invoices.integration.test.ts
artifacts/api-server/src/services/invoices.ts
artifacts/highplains-crm/package.json
artifacts/highplains-crm/src/App.tsx
artifacts/highplains-crm/src/components/estimates/EstimateDiscountRow.tsx
artifacts/highplains-crm/src/components/estimates/PdfPreviewDialog.tsx
artifacts/highplains-crm/src/components/invoices/InvoiceDetailsCard.tsx
artifacts/highplains-crm/src/components/invoices/InvoiceLinesCard.tsx
artifacts/highplains-crm/src/components/invoices/InvoiceSideRail.tsx
artifacts/highplains-crm/src/components/invoices/InvoiceStatusPill.tsx
artifacts/highplains-crm/src/components/invoices/InvoiceTable.tsx
artifacts/highplains-crm/src/components/invoices/InvoiceTotalsCard.tsx
artifacts/highplains-crm/src/components/invoices/InvoicingRail.tsx
artifacts/highplains-crm/src/components/invoices/NewInvoiceDialog.tsx
artifacts/highplains-crm/src/i18n/locales/en.ts
artifacts/highplains-crm/src/i18n/locales/es.ts
artifacts/highplains-crm/src/lib/invoices.ts
artifacts/highplains-crm/src/pages/InvoiceCenter.rendered.test.tsx
artifacts/highplains-crm/src/pages/InvoiceEditor.tsx
artifacts/highplains-crm/src/pages/InvoicingHub.tsx
artifacts/highplains-crm/src/pages/SettingsFlags.rendered.test.tsx
artifacts/highplains-crm/src/pages/SettingsLicenseMove.rendered.test.tsx
artifacts/highplains-crm/src/pages/SettingsPage.features.test.tsx
artifacts/highplains-crm/src/pages/SettingsPage.tsx
docs/invoicing/invoice-center-draft-api.md
docs/invoicing/reports/invoice-center-ic2.md
docs/ownership/data-ownership-map.md
lib/db/src/estimateMath.ts
lib/db/src/invoiceContracts.ts
lib/db/src/schema/invoices.ts
scripts/src/invoice-center-browser-fixture.ts
scripts/src/verify-invoice-center.ts
```
