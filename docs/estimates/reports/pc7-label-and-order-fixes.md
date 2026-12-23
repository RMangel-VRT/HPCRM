# PC7 — Project Center: label and order fixes

**Date:** December 23, 2026
**Governing brief:** `attached_assets/Pasted--Replit-prompt-Project-Center-PC7-three-label-and-order_1798057292483.txt`
(follows `attached_assets/project-center-RULES_1797463787140.md`)

No database change, no migration, no new endpoint. Nothing was published.

## Audit of the brief against the code (`main` @ `556be5b`; HEAD is a later publish commit with no code changes)

| Brief says | Found | Effect |
|---|---|---|
| `estimatesBoard.ts` puts `createdAt` on estimate-request tickets and spreads the ticket into the rule call | True. The file is in `artifacts/api-server/src/routes/`, not `services/`. `createdAt` is an ISO string or `null`. | No route change needed. |
| Legacy reason uses `{ count: days }` | `days` is `daysInStage`, the same number "New · 306 days" showed before; not days since creation. | Wording reads "Legacy: no CRM estimate · 306 days" with the stage age. |
| Change only the Progress card subtitle | The subtitle and the History empty state share `projectBilling.progressCard.noProgress`. | Only the subtitle now picks a key; History keeps "No progress recorded yet". |
| `project-center-RULES.md` | Not in `docs/`; only `attached_assets/project-center-RULES_1797463787140.md`. | Used the attached copy. |
| Leave the RFP list's `bucket.start` | The RFP list reads `rfpActions.bucket.*`. | Changing `estimateActions.bucket.start.hint` does not touch RFPs. |
| Cutoff only in the client | True: `LEGACY_ESTIMATE_REQUEST_CUTOFF_ISO` lived only in `shared/ticketVisuals.ts`. | Moved to `lib/db/src/estimateContracts.ts` (exported to the API through `@workspace/db`). |

No conflicts with the brief were found.

## Changes

1. **Old requests read "Legacy: no CRM estimate".**
   - `lib/db/src/estimateContracts.ts` now owns `LEGACY_ESTIMATE_REQUEST_CUTOFF_ISO` and `isBeforeLegacyEstimateCutoff`.
   - `shared/ticketVisuals.ts` imports them by relative path, uses the helper inside `isLegacyEstimateRequest`, and re-exports the constant. The ticket page badge logic is unchanged (LegacyFlowGuardrails tests pass untouched).
   - `estimateNextAction` takes `createdAt`; a `sent`/`proposal` request with no estimate created before the cutoff keeps the `start` bucket and its urgency and gets reason `estimateActions.reason.legacy` with `{ count: days }`. Stage `new`, requests with an estimate, requests after the cutoff and requests with no `createdAt` are unchanged.
   - Text: `reason.legacy` / `legacy_one` and `bucket.start.hint` ("Waiting to be priced" / "En espera de precio") in `en.ts` and `es.ts`.
2. **Needs Billing first on All projects.** `SECTION_ORDER` is `billing, work, closed`; `sortProjects` ranks `needs_billing` 0, Work steps 1, `closed` 2, with the same in-group tie-breaks. The customer Projects page (same sort) now lists Needs Billing projects first, as intended. Step numbers, colours, side menu, pipeline bar and sort note are unchanged.
3. **The line under Work complete matches the number.** New `unrecordedProgressKey` in `lib/projectCenter.ts`, used only when there is no `lastUpdate`: the project row (`work complete` / `from invoices billed` / `no progress yet`) and the Progress card subtitle (`Work complete` / `From invoices billed` / `No progress recorded yet`). Spanish strings added. No calculation changed.

## Screenshots

Captured from the running CRM dev server with Chromium, with `/api/*` answered by fixtures (admin user, read-only; writes refused). The Estimates board fixture's `nextAction` values were produced by running the real `estimateNextAction` rule (`generated-artifacts/pc7/fixtures.ts`, ignored), so the legacy reason shown is the server's output. No data was created or changed.

- Project Center › Estimates with legacy rows (1440 px): `assets/pc7/estimates-legacy-desktop.jpg`
- Same view at 1920 px, where the full reason text fits: `assets/pc7/estimates-legacy-wide.jpg`
- All projects with Needs Billing on top: `assets/pc7/all-projects-needs-billing-first-desktop.jpg`

Rendered reason texts: "Legacy: no CRM estimate · 214 days" (unassigned, red, Assign button), "Legacy: no CRM estimate · 306 days" (assigned, amber, Build estimate), "Edited 1 day ago", "Sent 5 days ago". The Start estimate card hint reads "Waiting to be priced".

**Observation (not changed, out of scope):** at 1440 px the action row's reason column truncates long reasons with an ellipsis, so "Legacy: no CRM estimate · 306 days" shows as "Legacy: no CRM estimate · …". The full text shows at wider widths. The column layout was left as is.

## Test results

- `artifacts/api-server/src/services/estimateNextAction.test.ts`: 38/38 passed (new cases: legacy `sent`/`proposal` assigned → amber, unassigned → red, both with count 306; created Dec 22 2026, `null` or missing `createdAt` → `new`; stage `new` and a sent estimate never legacy).
- `ProjectCenterPage.rendered.test.tsx`, `CustomerDetail.pc5.rendered.test.tsx`, `ProjectProgress.pc4.rendered.test.tsx`, `LegacyFlowGuardrails.rendered.test.tsx`: all passed.
- `EstimatesBoardPage.rendered.test.tsx`: 26/27; the one failure is the pre-existing "Send's needs-a-price path…" test named in the brief, left alone.
- Typecheck: `tsc --build` (libraries) passed. The CRM and API leaf typechecks report only their pre-existing errors; none are in the files this task changed.

## Confirmations

- No database change, no migration, no new endpoint.
- No ticket was changed, closed or deleted.
- Nothing was published.
