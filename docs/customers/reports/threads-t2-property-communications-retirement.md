# Threads T2 — Retire property Communications

## Scope and implementation

- Extracted the named `UnsortedCandidatesPanel({ customerId })` into
  `components/conversations/UnsortedCandidatesPanel.tsx` and changed only its
  import in `CustomerConversationsSection`. The extracted panel's full body
  and comments are byte-identical to the original. Only required imports moved.
- Removed the property Communications trigger/content and their imports.
  Overview, the role-gated Service Checklist, placeholder property/customer,
  contracts and tickets remain unchanged. No customer Threads replacement.
- Deleted `CommunicationListTab.tsx`, including its obsolete helper exports.
- Removed only the legacy component import and two-test `communications`
  describe block from `cp4.rendered.test.tsx`. An exact-content comparison
  confirmed every unrelated block is unchanged.
- Removed only the always-empty property communications GET handler and its
  comments from the API routes file.
- No changes to LogCommunicationForm, Compose, ConversationPane, replies,
  Unsorted handling/endpoints, customer/general communications endpoints,
  translations, stored communications, schema, migrations or generated clients.
  The OpenAPI spec had no property communications endpoint and was not edited.
  Nothing was published.

Paths above are relative to `artifacts/highplains-crm/src` unless noted.

## Focused client verification

Artifact-local command:

```sh
pnpm --filter @workspace/highplains-crm exec vitest run \
  src/components/customer/page/__tests__/cp4.rendered.test.tsx \
  src/components/conversations/UnsortedCandidatesPanel.rendered.test.tsx \
  src/pages/PropertyDetail.rendered.test.tsx
```

**Passed: 3 files, 24 tests.** The original cp4 file passed all 15 tests before
editing; its remaining 13 tests pass after removing the two obsolete cases.

New rendered coverage verifies:

- Unsorted requests remain expansion-gated and active-company-gated, with the
  original scoped query key, encoded customer URL and 30-second stale time.
- Sender/subject display, collapse, empty state and the existing fetch-failure
  behavior are preserved.
- Routing sends the encoded email ID, same customer and company header;
  disables the action while pending; emits the original translated success
  toast; invalidates the same four prefixes; refreshes the visible result.
- Failed routing keeps the candidate, re-enables the action and shows the
  existing destructive toast without success invalidation.
- Customer Threads still conditionally renders suggestions and passes the
  customer/filter through to its workspace.
- Admin and office see only Overview and Service Checklist; switching between
  them retains the existing property context. Other tested roles see Overview
  only. No customer Threads is introduced on the property page.

## Reference checks

- Zero legacy component/helper references across CRM source, OpenAPI and
  generated API clients/validators:
  `CommunicationListTab`, `commTypeLabel`, `commStatusLabel`, `isLoggedComm`,
  `matchesCommChip`, `CommChip`, `LoggedCommFields`.
- Zero property communications endpoint references/callers across CRM source,
  API source, OpenAPI and generated API clients/validators. Searched both
  literal property URL shapes and query-key array construction.
- Broader same-line searches match negative tab assertions and unrelated
  customer navigation arrays, not endpoint callers.
- `git diff --check` passed. The changed page's Vite-transformed module
  responded HTTP 200.

## Visual verification

Inspected the running development property page at
`/dashboard/properties/t2-placeholder`, desktop 1440 × 1000.
Browser-only synthetic admin authentication and harmless API responses were
used; all API writes were blocked. No real credentials, customer edits,
email sending, data seeding or broad browser journey were needed.

The screenshot confirms Main Entrance, Overview selected, Service Checklist,
no Communications tab, all three unchanged Overview cards, and no horizontal
overflow or clipping. The initial harness returned the wrong scheduling queue
shape; correcting that stub resolved its sidebar error. The final page load
had no console/page errors.

Screenshot: `generated-artifacts/threads-t2/property-overview.png`.
The Service Checklist interaction is covered by rendered tests; it was not
clicked in the visual pass.

Both existing web/API workflows restarted successfully. The frontend served
normally and API logs reached “Server listening.” Existing startup routines
ran as part of the normal server startup; no schema/migration command was
invoked for this task.

## TypeScript baseline comparison

The exact root `pnpm run typecheck` command was run on the starting checkout,
an isolated untouched HEAD archive, and the final working tree. Root checks
still fail with existing API errors; this task does not claim a clean root
typecheck or repair unrelated failures.

- Starting checkout: **576 diagnostics**, exit 2.
- Isolated checkout: **576 diagnostics**, exit 2.
- Final working tree: **575 diagnostics**, exit 2.
- After mapping removed-line offsets: **zero new diagnostic locations/codes**.
- The single removed diagnostic is `TS7030` on the retired property GET handler
  (original line 9022).
- Twelve archive-vs-working-tree message differences were inspected: five
  use the equivalent DB `src/index` versus declaration `dist/index` import,
  one truncates a reordered role union differently, and six reorder inferred
  properties/unions. These are not new failures.
- Existing root failures include `TS7030` missing returns in auth/routes,
  `TS2339` stale `seedAllTicketTypes`/Zod `.errors` references,
  `TS2352` test casts, and `TS2347`/`TS7006` in the shared frontend schema
  imported by API tests. Full diagnostics are retained, not repaired.

The root recursive command stops on its existing API failure before reporting
the CRM result. Independent artifact-local CRM baseline/final checks therefore
also verify the changed frontend and new tests; see the final results below.

- `pnpm --filter @workspace/highplains-crm run typecheck`: isolated baseline
  **183 diagnostics**, final **183 diagnostics**, both exit 2, with **zero new
  diagnostics and no message differences**. Existing failures are mostly the
  shared schema's untyped calls/parameters, plus unrelated page/component/test
  errors. No diagnostic names the changed production components or new tests.
- The independent check caught a new test assertion accessing a narrower
  query-options type. The assertion was corrected without changing production
  code. The six panel tests passed again after that correction.

Full logs, exit codes, line-aware comparison script and comparison JSON are
retained under ignored `generated-artifacts/threads-t2/`. The temporary source
archive is removed after comparison so repository discovery cannot treat it as
another active project.
