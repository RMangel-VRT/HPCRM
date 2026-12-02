# SN7 — Snow map access

## Outcome and scope

The existing Snow plan now has one shared Map/PDF button pair in lane stops,
Needs a team cards, the By property table, and the property drawer. No mobile,
storm/run-sheet, billing, ticket-generation or production behavior was changed.
No real customer files were uploaded, moved or recategorized. Nothing was published.

Drawn snow geometry remains owned by `customer_map_layers`; uploaded snow-map
files remain ordinary `customer_documents` with the explicit `snow_map` category.
The ownership map documents both owners. The request date is not a receipt flag.

## Database and contracts

- Migration: `.migration-backup/migrations/0116_customer_snow_maps.sql`.
- The Development catalog initially contained the five-category
  `customer_documents_category_check` and the unrelated note-length check.
- New check: `customer_documents_category_check_v2`, permitting the five existing
  categories plus `snow_map`.
- Guarded drops: `customer_documents_category_check` and the historical
  `customer_map_documents_category_check`. The note check is untouched.
- Applied through the strict migration runner: **one applied, zero baselined,
  130 already current**. No startup DDL or production runner was added.
- The socket-only PostgreSQL migration rehearsal creates the historical
  document table, executes the existing CP5 migration and SN7 migration, repeats
  SN7, accepts `snow_map`, rejects `unknown`, checks both old category constraints
  are absent, and verifies an old row/path/category survived unchanged.
- Both Drizzle schema copies, the shared document category tuple and document
  insertion validation include the category.
- Both Snow plan contract copies require
  `snowMapDocuments: CustomerDocumentDto[]` on every property.

`readSnowPlan` makes one additional batched document query, scoped to the active
company, covered property IDs and `snow_map`. Results are newest-first, with an
ID tie-breaker, and pass through the existing safe `documentDto`. The field
contains normal document metadata and existing authorized `openUrl` /
`downloadUrl` values, never storage paths. `hasSnowMap` still means active drawn
snow layers only. A map readiness issue requires both map kinds to be missing.

## Interaction details

- Map opens a full-viewport Radix dialog without leaving the plan. The property
  name is the title; focus is trapped and restored to its Map button. Close and
  Escape preserve an underlying drawer, plan filters, season and view.
- `LayerMapViewer.initialCategories` initially enables/fits snow only while
  keeping other layers toggleable. Omitting it starts all categories on.
  Manual choices survive ordinary refetches; controlled `shownLayerIds` still
  wins. Customer/company/viewer changes remount local geometry/visibility state.
- One PDF opens its existing authorized open URL synchronously in the click.
  Images use `DocumentLightbox`; other file kinds use the download URL. Multiple
  files show a count and a newest-first list of icon, name and upload date.
- Missing editor controls go to existing Maps or Documents destinations.
  Documents uses `customerPageHref` plus `filter=snow_map`. Read-only missing
  controls are amber/disabled, with keyboard-discoverable tooltips.
- Buttons isolate click, pointer and drag events from cards/chips. Accessible
  names include the property; native keyboard activation remains intact.
- Documents reads and updates its allowlisted filter in the URL. Refresh
  preserves a linked filter; ordinary links to another customer start at All.
  Both file-picker and drop uploads capture the selected real category before
  awaiting the upload URL. All/From contracts retain saved preference behavior.
  Finalization retains the initiating customer and does not show an old
  customer's metadata sheet after a customer switch.
- Document mutation invalidation also refreshes the Snow plan projection.
- Mark requested remains; Clear request is available when either map kind is
  on file and a request date exists. Missing controls show the recorded request
  date. Drawer help and category/control strings are in English and Spanish.

## Verification

**71 focused tests passed**:

| Command/suite | Result |
| --- | --- |
| CRM Vitest: `SnowMapButtons.rendered`, `SnowPlan.rendered`, `PlanDrawer.rendered`, `LayerMapViewer.rendered`, `cp5.documents.rendered` | 52 passed |
| API Vitest: `src/routes/snowPlan.integration.test.ts` | 18 passed |
| API Vitest: `src/services/snowMapMigration.test.ts` | 1 passed |

The rendered tests cover has/missing/requested/read-only controls, direct file
opening, file-list order, drawer/card isolation, nested Sheet/Dialog close and
focus restoration, category-driven initial geometry bounds, controlled layer
visibility, manual visibility after refetch, linked filter remount, picker/drop
category defaults, and a filter change while an upload URL is pending.

The real-DB route tests cover existing coverage/team/readiness safeguards plus
same-company/property/category document filtering, safe DTO fields, newest-first
ordering, document-only map readiness, and active-vs-inactive drawn snow layers.

Other checks:

- `check-schema-drift`: passed, including required SQL objects and full logical
  declaration parity against a separately created socket-only PostgreSQL database.
- `git diff --check`: passed.
- Root `pnpm run typecheck`: **575 errors before, 575 after**, exit 2 both times.
  There are no added file/error-code pairs or errors in the changed runtime
  files. Existing diagnostics were not repaired or hidden. One existing
  equipment-route inferred union renders its fields in a different order.
- Both managed CRM/API workflows were restarted once and are running. API build
  and startup succeeded; the frontend connected without browser console errors.
- The screenshot tool timed out capturing the signed-out preview. No signed-in
  browser verification or mobile verification is claimed; the UI evidence above
  is rendered-component verification, not a live end-to-end browser pass.

Raw check logs are in ignored `generated-artifacts/sn7-*`; these generated logs
are not a deployment dependency.

## Changed files

Paths under `artifacts/highplains-crm/src/`:

- `components/snow/SnowMapButtons.tsx` and its new rendered test.
- `components/snow/PlanDrawer.tsx` and its rendered test.
- `pages/SnowPlan.tsx` and its rendered test.
- `components/LayerMapViewer.tsx` and its new rendered test.
- `components/customer/documents/DocumentsPage.tsx`.
- `components/customer/documents/useDocumentUploads.ts`.
- `components/customer/documents/useCustomerDocuments.ts`.
- `components/customer/documents/__tests__/cp5.documents.rendered.test.tsx`.
- `i18n/locales/en.ts`, `i18n/locales/es.ts`.
- `lib/snowPlan.ts`, `shared/schema.ts`.

Other runtime/test/schema files:

- `artifacts/api-server/src/services/snowPlanRead.ts`.
- `artifacts/api-server/src/routes/snowPlan.integration.test.ts`.
- `artifacts/api-server/src/services/snowMapMigration.test.ts` (new).
- `lib/db/src/customerDocumentContracts.ts`.
- `lib/db/src/snowPlanContracts.ts`.
- `lib/db/src/schema/schema.ts`.
- `.migration-backup/migrations/0116_customer_snow_maps.sql` (new).

Documentation: `docs/ownership/data-ownership-map.md` and this report.
