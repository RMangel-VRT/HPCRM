# Project Center Lists: All by Default, Urgent First

**Date:** December 21, 2026  
**Governing brief:** `attached_assets/Pasted--Replit-Prompt-Project-Center-Lists-Default-to-All-Urge_1797890197541.txt`  
**Database migration:** None

## Views Audited and Touched

All Project Center flow steps were checked against the "What needs you" action-list layout (`Urgent · Needs action · Waiting on customer · All`):

| Project Center step | Route | Component | Uses action-list tabs? | Touched |
|---|---|---|---|---|
| 1. Requests | `/dashboard/estimates?stage=requests` | `EstimatesBoardPage.tsx` | Yes | Yes |
| 2. Estimates (and unsplit board) | `/dashboard/estimates?stage=estimates`, `/dashboard/estimates` | `EstimatesBoardPage.tsx` | Yes | Yes |
| 3. Work (`ready_to_schedule`, `scheduled`, `in_progress`) | `/dashboard/projects?view=...` | `ProjectCenterPage.tsx` | No (project table layout) | No |
| 4. Needs Billing | `/dashboard/projects?view=needs_billing` | `ProjectCenterPage.tsx` | No (project table layout) | No |
| 5. Closed | `/dashboard/projects?view=closed` | `ProjectCenterPage.tsx` | No (project table layout) | No |

`BidsBoardPage.tsx` (Contracts › RFP Center) is outside Project Center and does not share `EstimatesBoardPage.tsx` or `estimateActionList.ts`'s comparator; it was left untouched per scope.

## Summary Card vs Tab Count Investigation

**Finding:** The summary cards (`Follow up`, `Record decision`, `Ready to send`, `Finish drafts`, `Start estimate`) were **wrongly scoped to the active tab** (`scoped.filter(...)`) instead of the filtered step population (`filtered.filter(...)`), whereas both the summary line above them (`needs.length`) and the **Needs action** tab badge (`scopeCount("action")`) counted `filtered`.

Because the page previously defaulted to the **Urgent** tab, any step with 0 urgent items (such as Requests with 30 non-urgent requests) produced an empty `scoped` list—causing every summary card to display `0` while the **Needs action** tab displayed `30`. The same discrepancy also occurred whenever a user switched to **Waiting on customer** or **Urgent**.

**Fix:**
- Summary cards now count `filtered.filter((r) => r.nextAction.bucket === b)`, so the sum of the five action cards always equals the **Needs action** tab count and the summary line above them.
- Clicking a summary card while on a narrower tab (`urgent`, `waiting`, or `won`) switches the URL tab to `all` so the list always renders the exact number of rows shown on the card.

## Changes Made

1. **Default tab = All + URL persistence (`?tab=`):**
   - `parseBoardTab` and `buildBoardTabUrl` added in `artifacts/highplains-crm/src/lib/estimateActionList.ts`.
   - `EstimatesBoardPage.tsx` derives the active tab from `useSearch()` (defaulting to `all` when `?tab=` is absent or invalid) and updates `?tab=urgent|action|waiting|all` via wouter navigation while preserving `?stage=`.
   - `artifacts/highplains-crm/src/lib/ticketListReturn.ts` allowlists `tab` on `/dashboard/estimates` so opening a request or estimate and returning preserves the selected tab.
2. **Four-group ordering and stable tiebreaks:**
   - Added `compareActionListRows`, `rowGroup`, and `groupRows` in `artifacts/highplains-crm/src/lib/estimateActionList.ts`:
     1. **Urgent:** most overdue first (past-due `followUpDate` / sent `validUntil`, then idle/stage age).
     2. **Needs action:** soonest due or most overdue first (`followUpDate` / sent `validUntil` ascending), then oldest `createdAt` (fallback `daysInStage` descending).
     3. **Waiting on customer:** oldest `estimate.sentAt` first (longest wait on top).
     4. **Everything else:** newest activity first (`updatedAt`, `acceptedAt`, `draftEditedAt`, `sentAt`, `createdAt`).
     - Ties are broken stably by estimate number (`estimate.number ?? estimateNumber`) or ticket ID (`id`) with numeric-aware comparison.
   - `artifacts/api-server/src/routes/estimatesBoard.ts` and `lib/db/src/estimateContracts.ts` now include optional `createdAt` and `updatedAt` ISO timestamps on `estimate_request` board tickets (without changing `rfp_request` / Bids ticket keys).
   - `compareRows` in `lib/db/src/estimateContracts.ts` was left intact for `dashboardSections.ts` compatibility.
3. **Urgent highlighting and collapsible group dividers in All:**
   - `EstimateActionRow.tsx` keeps the 4px red left accent (`hsl(var(--est-danger))`) and adds a small `Urgent` / `Urgente` badge (`data-testid="badge-urgent-<id>"`) on urgent rows.
   - In `All`, `EstimatesBoardPage.tsx` renders light group dividers (`Urgent · N`, `Needs action · N`, `Waiting on customer · N`, `Everything else · N`) and omits dividers for empty groups.
4. **Empty state:**
   - Renders only when the active tab has no visible rows. `"Nothing urgent right now."` appears only on the **Urgent** tab.
5. **Translations:**
   - Added `estimateActions.urgentBadge` and `estimateActions.group.{urgent,action,waiting,other}` to both `en.ts` and `es.ts`.

## Verification Results

- `pnpm --filter @workspace/api-server exec vitest run src/routes/estimatesBoard.test.ts` — **106 passed (106)**.
- `pnpm --filter @workspace/highplains-crm exec vitest run src/lib/ticketListReturn.test.ts` — **7 passed (7)**.
- `pnpm --filter @workspace/highplains-crm exec vitest run src/pages/EstimatesBoardPage.rendered.test.tsx` — **26 passed, 1 pre-existing failure** (`Send's needs-a-price path keeps the dialog open with the confirmation, then sends anyway`, which expects `method: "email"` while `SendDialog` defaults to `"hard_copy"`; verified pre-existing before any edits).
- `pnpm run typecheck` — `typecheck:libs`, `highplains-mobile`, `mockup-sandbox`, and `scripts` passed cleanly; **0 errors in any file touched by this task**. Pre-existing typecheck errors remain in unrelated files in `artifacts/api-server` (e.g. `src/auth.ts`, `src/lib/myExtraBillableBatches.test.ts`, `src/lib/plantEnrichment.test.ts`) and `artifacts/highplains-crm` (e.g. `src/App.tsx`, `src/shared/schema.ts`, `src/pages/__tests__/snowSB*.rendered.test.tsx`).

## Deviations

- **Pre-existing root typecheck & `SendDialog` test failures:** Left unrelated pre-existing typecheck errors and the pre-existing `SendDialog` default-method test assertion untouched to stay strictly within task scope.
- **No `ticketNumber` column on `tickets`:** The `tickets` schema has no separate numeric ticket number column; tiebreaks use `estimate.number ?? estimateNumber ?? ticket.id` with numeric-aware locale comparison and `id` as final fallback.
