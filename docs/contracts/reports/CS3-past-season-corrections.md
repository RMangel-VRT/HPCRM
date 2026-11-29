# Correct past seasons with an audit reason

Verified in development on November 25, 2026, using the assigned plan, the
complete CS3/CS-00 attachments and the merged CS1, CS2 and payment-schedule
implementations and handoffs.

## Delivered behavior

- The four existing season editing endpoints accept an optional URI-encoded
  correction reason. Missing means the existing editability and history path;
  present-but-empty, malformed encoding and invalid trimmed lengths return 400.
  Office correction requests return the specified 403. Corrections require the
  initiating company header and an admin correcting an ended signed, active or
  renewed season, strictly before the Colorado company day.
- Closed seasons remain closed. Draft/sent, current and future signed seasons
  reject correction intent and continue using ordinary edits instead.
- Date corrections retain the company-first agreement locking. Agreement
  seasons are reread after locking, inclusive overlaps exclude lost/cancelled
  neighbors, and a recorded non-renewal prevents actual date changes only.
  Scope, rates and payment corrections remain available on that season.
- Existing snow, exact-window, pre-start and pattern-expansion rules are
  unchanged. Exact rows are never automatically moved or trimmed. An extension
  into the present makes later edits ordinary again; it does not leave a
  correction capability attached to the season.
- Successful correction writes use outcome history, retaining the existing
  field list, scope/payments label or detailed rate-change summary beneath
  `Corrected past season (<reason>): ...`. Existing pre-start authorization
  history is retained. No correction uses `Edited after signing:`.
- Detail GET adds the admin-only capability in the route. No new user
  dependency was added to the shared detail loader.
- The English/Spanish dialog requires a trimmed 5–500-character reason. The
  selected season alone becomes editable, with an amber reason strip and Done.
  The header helper allowlists the exact company, term, method and four
  endpoints. Normal lifecycle, non-renewal, renewal, review and document
  controls do not gain permissions.
- Save retains fields → scope → payments → rates order and existing
  error/toast handling. Failure preserves the reason and retryable draft;
  success, cancellation, Done and season switching clear correction mode.
  Dirty exits retain the existing save/discard/keep-editing protection.
  Writes invalidate contract detail/list, attention and revenue queries.

## Automated verification

Logs and comparison output are retained under ignored
`generated-artifacts/cs3/`. The groups below overlap; their counts must not be
added as unique-test totals.

| Check | Result |
| --- | --- |
| `CONTRACT_CORRECTIONS_DB_TEST=1 pnpm --filter @workspace/api-server exec vitest run src/lib/contractCorrections.integration.test.ts src/routes/contractCenterLifecycle.test.ts src/lib/revenuePlanning.test.ts --maxWorkers=1 --no-file-parallelism` | 3 files, 172 passed |
| `CONTRACT_PAYMENTS_DB_TEST=1 pnpm --filter @workspace/api-server exec vitest run src/lib/contractPaymentSchedules.integration.test.ts src/routes/contractCenterLifecycle.test.ts src/lib/contractCenterService.test.ts src/lib/contractRevenue.test.ts src/lib/incomeStreams.test.ts --maxWorkers=1 --no-file-parallelism` | 5 files, 155 passed; before the final four history-rollback route cases |
| `contractPaymentSchedules.test.ts`, correction integration, revenue and income regression group | Correction/payment unit/revenue/income checks passed; the legacy payment integration initially failed on its missing CS2 separate-contract reason |
| `PastSeasonCorrection.rendered.test.tsx` | 20 passed |
| `RenewDialog.rendered.test.tsx`, `FeesSchedule.rendered.test.tsx`, `contractSave.test.ts`, correction rendered group | 4 files, 45 passed before the final three panel-save cases |
| `NonRenewal.rendered.test.tsx` | 6 passed alongside the correction suite; correction Billing test initially used the wrong existing save-button selector and was fixed |
| `src/pages/ContractCenter.rendered.test.tsx` | 17 passed |
| Root `pnpm run typecheck` | Existing failure retained; not claimed green |
| Isolated unchanged-HEAD versus final API typecheck | 585 diagnostics each; zero added/removed locations or TypeScript codes |
| Isolated unchanged-HEAD versus final CRM typecheck | 183 diagnostics each; zero added/removed locations or TypeScript codes |
| Managed API build/start and web restart | Passed; real document-render runtime build verification also passed |
| `git diff --check` | Passed |

The existing payment integration's creation fixture now supplies a reason for
its deliberately separate independent examples, as required by merged CS2.
Production behavior and its assertions were not weakened.

The database coverage uses real PostgreSQL and UUID-owned disposable companies.
It covers all four endpoints; expired signed/active/renewed statuses; office
denial; missing, empty, malformed, short and oversized reasons; current/end-day,
draft/sent and closed refusals; real cross-company isolation; inclusive overlap
at both boundaries; closed-neighbor tolerance; non-renewal dates versus other
corrections; pattern re-expansion; exact row retention/window/pre-start rules;
snow validation; ordinary history; and unchanged data/history after refusals.
Route checks additionally inject failure into each correction's history write
and prove the whole transaction rolls back.

Revenue was checked through the unchanged real revenue loader:

- Hyland-shaped fixture: old end October 31, next start December 1; extension
  through November 30 and the added November obligation increased that year's
  revenue by exactly **394,500 cents**. The test company day is December 1 so
  both correction writes target an ended season.
- Twin Shores-shaped fixture: old November–February term initially held twelve
  $1,645 pattern obligations; its March–October duplicates were removed by an
  exact replacement. Revenue fell exactly **1,316,000 cents** and the next
  season's $1,670 obligations and history remained unchanged.
- A separate case extends a season into the present, refuses subsequent
  correction intent, and confirms a header-free payment edit succeeds with
  ordinary history.

## Running signed-in verification

One browser pass used a generated disposable admin and past season:

1. Checked read-only state, eligibility button, blank/short reason gating,
   dialog and amber strip, and unchanged action/document permissions.
2. Saved Details notes with the company and encoded correction headers;
   reloaded and verified the persisted note and attributable correction history.
3. Re-entered correction and saved a $10 exact October Grounds obligation;
   reloaded and verified both the dated payment and correction history.
4. Re-entered and used Done without edits; no mutation fired and read-only
   returned. No status, renewal or non-renewal action was executed.

Screenshots inspected include `zilu14` (correction strip/editor) and `k7qhea`
(saved correction), with reload evidence `btb6yp` and `1hqwc5`. The separate
unsigned app screenshot timed out; the successful signed-in browser screenshots
cover the actual changed page. The only observed browser console error was the
expected signed-out 401 probe. Full error-level capture was not exhaustive.

All disposable integration fixtures and the browser company/user were removed.
The generated browser credential file was deleted. The temporary baseline source
archive was removed; logs remain.

## Scope and limitations

No schema declarations, migrations, board/revenue calculations, status
implementation, inactivation sweep, CS1 merge or CS2 creation behavior changed.
No publication, production writes or real-customer repairs were performed.
Existing repository type errors and tooling warnings remain; this work does not
claim to fix them.

## Original completion validation blocker

The completion code review passed. The configured
`pnpm --filter @workspace/scripts run check-required-extensions && pnpm --filter @workspace/scripts run check-schema-drift ...`
validation did not pass: its final declaration-parity stage found three
development database columns missing from this checkout's declarations:
`invoice_qbo_pushes.qbo_environment`, `invoice_qbo_pushes.qbo_realm_id` and
`invoice_qbo_pushes.request_snapshot`. Required extensions, the declared-column
drift check and required SQL objects all passed.

These QuickBooks invoice schema changes are unrelated to season corrections.
This task intentionally does not copy declarations from an unmerged feature,
alter those columns, add a migration or bypass the configured check. The task
was left incomplete pending integration of the matching QuickBooks schema code
into main and a fresh completion-validation run.

### Integration retry

After the QuickBooks invoice work merged, this task was rebased onto current
main, including monthly billing. The one handler conflict was resolved by
retaining both the incoming Invoice Center access gate and this task's
admin-only correction validation. No schema fix or migration was authored here.

Post-rebase regression checks passed: 148 service/route checks and 20 rendered
correction checks. Both managed services restarted successfully. The configured
completion validation is rerun against this integrated state rather than
bypassed. The baseline typecheck comparison above describes the original CS3
implementation, not the later incoming Invoice Center changes.
