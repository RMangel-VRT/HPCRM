# RFPs What needs you — verification

## Scope delivered

- Replaced the visible Bids board with the RFP action list. Existing `/dashboard/bids` and `/api/bids/board` identities remain stable.
- Added Onboarding to the RFP population and dashboard-owned statuses. The dashboard and page share the loader, server classifier, action predicate and exact urgency/age comparator.
- Loaded only the specified keyed answers in one company/type-scoped bulk query; added follow-up data, linked seasons and next actions without exposing estimate-only fields.
- Added the board's OpenAPI source contract, regenerated clients/validators, and validated the actual HTTP response with the generated response schema.
- Built the five cards, four scopes, filters, exact primary/menu actions, guarded assignment/follow-up, lazy details, reusable pure ladder, independent keyboard-accessible expansion and isolated 30-minute session restoration.
- Preserved the existing ticket details query key and contract/document targets. Scroll restoration uses the actual application `<main>` scroller, including after unmount.
- Added English/Spanish labels, including seeded service/source answers and the dashboard's prioritized RFP reason.
- Enabled direct RFP creation preselection through the existing helper and one-time claim guard.

## Predecessor and visual reference

The current base contains the merged RFP labels/documents/Response due implementation and its verification report in `docs/rfp-p1-verification.md`. The code retains deadline ownership in `proposal_due_date`, not `tickets.dueDate`.

The owner supplied the approved reference afterwards as `attached_assets/rfps-mockup_1796050760551.html`. Both were rendered in Chromium at 1440×1000 using the reference's eight RFPs. For the app, their next actions came from the real server classifier for November 30, 2026. The browser received intercepted fixture responses only; no sign-in, database read or write occurred. Screenshots are in ignored `generated-artifacts/rfp-visual/` (`mock-*` and `app-*-en/es`).

Matches the reference: header/summary/RFP request button, five cards with icons, counts, red dot, priced hints and wording; scope toggle with counts; search/assignee controls; row grid, 4px urgency band, step pill, contract dot and whole-dollar price, due date colouring and current-year date omission; reason/detail/assignee wording and ordering (identical rows and order); open tint/band; Progress caption with “Step N of 8”; ladder states; Request/Contract (“/yr”)/Recent activity columns; footer and Open ticket.

Intentional differences, because the written pack wins:

- Non-assign/follow-up/contract rows show **Open ticket**, not the reference's Start review, Schedule walk, Send contract and Open checklist buttons. The pack forbids status-changing list buttons and defers onboarding tool links.
- Each row has the pack's More menu.
- The expanded Response due reads “in N days”/“N days ago”, as specified, not “(N days)”.
- When Response due overrides a reason, the stage reason becomes the detail exactly as the server provides it (for example “No contract yet, 12 days”).
- Contract status dots reuse the existing Contract Center status component colours.
- The app's real sidebar/top bar replace the reference's simplified shell.

## Checks and results

```sh
pnpm --filter @workspace/api-spec run codegen
pnpm --filter @workspace/api-server exec vitest run \
  src/services/rfpNextAction.test.ts src/services/estimateNextAction.test.ts \
  src/routes/estimatesBoard.test.ts src/routes/dashboardSections.test.ts
bash artifacts/api-server/scripts/test-rfp-p2.sh
pnpm --filter @workspace/highplains-crm exec vitest run --config vitest.config.ts \
  src/pages/RfpsPage.rendered.test.tsx src/lib/rfpLadder.test.ts \
  src/pages/NewTicket.preselection.test.tsx src/pages/NewTicket.rfp.test.tsx
pnpm --filter @workspace/highplains-crm exec vitest run --config vitest.config.ts \
  src/components/dashboard/SectionRouter.rendered.test.tsx
pnpm --filter @workspace/scripts exec tsx src/compare-rfp-typecheck-baseline.ts
git diff --check
```

- Code generation and library declaration builds passed.
- **229 server unit/request-mock tests passed**, covering every classifier table row, age thresholds, all deadline boundaries (past, today, 3/4/7/8 days), stage-urgency preservation, Colorado midnight, contract liveness, required-answer counts and existing Estimates behavior.
- **9 real-PostgreSQL tests passed** in a fresh disposable local database, including the real board HTTP handler and generated validator, exact answer scoping, serialized next actions/follow-up/contracts, Onboarding, closed-status exclusion, dashboard/page count/reason parity, My Tickets exclusion and existing dashboard/Estimates integration checks.
- **67 RFP/creation/ladder/formatting/dashboard client tests passed**: 27 rendered page tests, 7 pure ladder tests, 4 formatting tests (whole dollars, current-year dates, Colorado history days, past due wording), 16 creation/preselection tests and 13 dashboard tests (English/Spanish RFP reasons and unchanged Estimate reasons).
- Existing `EstimatesBoardPage.rendered.test.tsx` Estimate cases: **20 passed / 1 failed**. The pre-existing failure remains `Send's needs-a-price path keeps the dialog open with the confirmation, then sends anyway`: it expects `method: email`, receives `method: hard_copy`. The predecessor report records the same baseline failure. No Estimate Request test case or behavior was changed. Obsolete RFP-board assertions were replaced with RFP-action-list tests; they formerly lived alongside Estimate cases.
- Typecheck diagnostic comparison: API **585 baseline / 585 current**, CRM **183 baseline / 183 current**; **zero added diagnostics**. These are diagnostics, not passing full-project typechecks.
- `git diff --check` passed.

Logs are retained in ignored `generated-artifacts/rfp-p2-*` outputs.

## Old board and scope boundaries

`OpportunityBoard.tsx` remains in the repository. There are **no remaining imports** under the CRM `src/` tree.

No shipped schema/DDL migration, publishing, direct production write, real-customer test-data modification, RFP status-changing list button, booking feature, onboarding tool link, section rail or board toggle was added. Test writes used only the guarded disposable local PostgreSQL cluster, which was stopped at the end of each run.

The ticket-header ladder and Back to RFPs remain the already planned next slice. No duplicate follow-up task was proposed for that work.

## Completion validation

The configured command
`pnpm --filter @workspace/scripts run check-required-extensions && pnpm --filter @workspace/scripts run check-schema-drift`
**passed** on November 30, 2026, after this task's base caught up with the main project.

- Required extensions, declared-column drift and required SQL-object checks passed strictly.
- The earlier `invoice_lines` differences disappeared because the invoice line-editor declarations are now in this task's base.
- Declaration parity matched. The only objects not compared were **49** undeclared Development objects (columns, constraints and indexes) on `snow_plan_needs`, `snow_site_settings` and `snow_team_stops`. These belong to the unmerged Snow plan, readiness and route-ordering task. The owner-authorized exception for exactly those three tables was already in the main project's parity checker. It fails if any of those tables gains a declaration. This task did not add, widen or change the exception or any validation command.
- No schema objects were created, changed or dropped.

Note: the completion review flagged that invoice line creation, swap and reset in `artifacts/api-server/src/services/invoices.ts` copy an estimate snapshot's zero price for missing catalog prices and text-only labor rates. That code came from the invoice line-editor work already merged into this task's base; this task does not modify it. It needs separate invoice work.
