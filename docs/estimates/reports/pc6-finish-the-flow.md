# PC6 — Project Center: Finish the Flow

**Date:** December 21, 2026  
**Governing brief:** `attached_assets/Pasted--Replit-Prompt-Finish-the-Project-Center-New-Button-Nat_1797889467241.txt`

## Deliverables

### 1. "New" split button on every Project Center page
- Added `ProjectCenterNewButton` (`artifacts/highplains-crm/src/components/projectCenter/ProjectCenterNewButton.tsx`) and `NewEstimateDialog` (`artifacts/highplains-crm/src/components/estimates/NewEstimateDialog.tsx`).
- Added an `actions` slot to `StepBand` and `FlowStepBand` (`StepBand.tsx`, `StepBand.css`) so the split button appears consistently in the top-right header on:
  - All projects (`/dashboard/projects`)
  - Every Project Center step view (`work`, `ready_to_schedule`, `scheduled`, `in_progress`, `needs_billing`, `closed`)
  - Requests (`/dashboard/estimates?stage=requests`) and Estimates board (`/dashboard/estimates`, `/dashboard/estimates?stage=estimates`), replacing the legacy "Estimate request" link
  - Estimates builder list (`/dashboard/estimates/builder` and every `?status=` sub-view)
- Pre-fills context when available: manager filter on Project Center (`assigneeName`) and assignee filter on Requests/Estimates (`assigneeId`) pre-fill the assignee on the native request form.
- Updated Dashboard's **Estimate Request** quick action (`CommandBand.tsx`) and Topbar **+ New → Estimate request** (`TopbarMenus.tsx`) to open `/dashboard/projects/requests/new`.
- Role-gated to `admin` and `office`.

### 2. Native estimate request form in the Project Center shell
- Added `NewEstimateRequestPage` at `/dashboard/projects/requests/new` (`artifacts/highplains-crm/src/pages/NewEstimateRequestPage.tsx`), registered in `App.tsx` for `admin` and `office`.
- Renders inside `SectionRailLayout` with `ProjectCenterRail` (`activeKey="requests"`), `StepBand` (`step="requests"`), breadcrumb **Project Center › Requests › New request**, and sidebar highlighted on **Project Center**.
- Includes all estimate-request fields: shared selectable-customer picker (`CustomerSearchInput` + quick-add prospect modal), title, description, work location (displays customer property address as default and submits `null` when untouched per `work-location-ownership.md`), assignee, schedule-by (preserved on `POST /api/tickets` for `estimate_request`), due date, priority, reference photos, and PDF documents.
- Submits exclusively through the existing `POST /api/tickets` API with `workType: "estimate_request"` (no second create path) and lands on `/dashboard/projects/requests/:ticketId?return=...` inside the Project Center, where `TicketEstimatePanel` provides **Create estimate / Start estimate**.

### 3. Stay inside the Project Center across navigation
- Added dedicated Project Center detail routes `/dashboard/projects/requests/:id` and `/dashboard/projects/jobs/:id` in `App.tsx`, rendering `TicketDetail` inside `SectionRailLayout` + `ProjectCenterRail` so browser refreshes and shared links keep the Project Center shell and sidebar active.
- Extended `ticketListReturn.ts` with strict allowlisting (no open redirects):
  - Accepts `/dashboard/projects` (optional `view` in `PROJECT_VIEWS`), `/dashboard/estimates`, and `/dashboard/estimates/builder` (optional `stage` in `requests | estimates`, optional `status` in `open | sent | accepted | declined | void`).
  - Rejects foreign origins, protocol-relative URLs (`//...`), backslashes, duplicate params, and unknown routes/values.
- Updated `TicketDetail`:
  - Breadcrumb shows **Project Center › {Step} › {Ticket title}** returning to the originating step/URL.
  - Back button shows **← {Step name}** returning to the originating URL with scroll restoration (falling back to `/dashboard/projects` only when no valid origin is present).
  - Delete and legacy-invoice move actions return to the originating Project Center step, never `/dashboard/tickets`.
- Updated `EstimateBuilder` ("All estimates" back link returns to originating Project Center step; Ticket link opens `/dashboard/projects/requests/:id` or `/dashboard/projects/jobs/:id` with `?return=`), `TicketEstimatePanel` ("Open estimate →" and create-estimate navigation preserve `?return=`), `EstimateActionRow`, `EstimatesBoardPage`, `EstimateBuilderList`, `ProjectCenterPage`, and `projectBillingPanelHref` (`#project-billing` deep links open in Project Center context).

### 4. One selectable-customer rule, write consistency, and mismatch report
- Added shared server + client module `lib/db/src/customerSelectability.ts` (exported from `@workspace/db`):
  - **Winning flag rule:** `customers.active` (`"true" | "false"`) wins on conflicting writes (`active = "false"` forces `status = "inactive"`; `active = "true"` clears `status = "inactive"` to `"active"`). Status-only writes keep `active` aligned.
  - **Read-time selectability:** `isCustomerSelectableForNewWork` requires BOTH `active !== "false"` and `status !== "inactive"`. Prospects with `active = "true"` remain selectable.
- Wired `reconcileCustomerFlags` into every customer create/update write path (`writeCustomer`, `saveCustomerSetup`, `storage.createCustomer`, `storage.updateCustomer`).
- Updated server search/picker endpoints (`storage.getCustomersPaginated`, `getCustomerSearch`, `getCustomerSearchWithChildren`, `GET /api/customers`, `GET /api/customers/search`) and all new-work client pickers (`CustomerSearchInput`, `NewTicket`, `TicketEditCustomerPicker`, `NewContractPage`, `ContractBuilderPage`, `BatchTicketDialog`, `CampaignsList`, `CrewWorksheetMaker`, `VisualScopeList`) to enforce the shared rule.
- On existing-record edits (`TicketEditCustomerPicker`), an inactive current customer still displays with an **Inactive** badge (`cp3.status.inactive`) while picker choices exclude inactive customers.
- Added admin-only read-only endpoint `GET /api/customers/flag-mismatches` returning customers whose `active` and `status` disagree (without modifying, merging, or deleting any customer rows).

## Link & Navigation Audit

| Surface | Element | Before | After | Notes |
| --- | --- | --- | --- | --- |
| All projects (`/dashboard/projects`) & step views | Header **New → Estimate request** | *(missing)* | `/dashboard/projects/requests/new?return=<currentUrl>[&assigneeName=...]` | Stays in Project Center |
| All projects & step views | Header **New → Estimate** | *(missing)* | Opens `NewEstimateDialog` → `/dashboard/estimates/builder/:id?return=<currentUrl>` | Stays in Project Center |
| All projects & step views | Row click / Project title | `/dashboard/tickets/:id#project-billing` or `/dashboard/estimates/:id#project-billing` | `/dashboard/projects/jobs/:id?return=<currentUrl>#project-billing` or `/dashboard/estimates/builder/:id?return=<currentUrl>#project-billing` | Stays in Project Center |
| All projects & step views | **Create invoice** button | `/dashboard/tickets/:id?bill=work#project-billing` | `/dashboard/projects/jobs/:id?bill=work&return=<currentUrl>#project-billing` | Stays in Project Center |
| All projects & step views | Visit / Schedule it line | `/dashboard/scheduling[?week=...]` | `/dashboard/scheduling[?week=...]` | **Intentional exit:** Scheduling owns crew/visit calendar |
| Requests (`/dashboard/estimates?stage=requests`) & Estimates board | Header CTA | `/dashboard/tickets/new?workType=estimate_request` | `ProjectCenterNewButton` (Estimate request → `/dashboard/projects/requests/new?return=...`, Estimate → dialog) | Stays in Project Center |
| Requests & Estimates board | Card title / "Open ticket" menu | `/dashboard/tickets/:id` | `/dashboard/projects/requests/:id?return=<currentUrl>` (or `jobs/:id` for won rows) | Stays in Project Center |
| Requests & Estimates board | Estimate number / "Open draft" / "Open estimate" / Build estimate | `/dashboard/estimates/builder/:id` | `/dashboard/estimates/builder/:id?return=<currentUrl>` | Preserves originating step |
| Requests & Estimates board | Won row owner link | `/dashboard/scheduling` | `/dashboard/scheduling` | **Intentional exit:** Scheduling owns crew dispatch |
| Estimates list (`/dashboard/estimates/builder`) | Header CTA | `New estimate` button only | `ProjectCenterNewButton` (`primary="estimate"`) | Both Estimate & Estimate request available |
| Estimates list | Estimate number link | `/dashboard/estimates/builder/:id` | `/dashboard/estimates/builder/:id?return=<currentUrl>` | Preserves status filter |
| Estimates list | Ticket link | `/dashboard/tickets/:id` | `/dashboard/projects/requests/:id?return=<currentUrl>` (or `jobs/:id` if accepted) | Stays in Project Center |
| Estimates list | Customer link | `/dashboard/customers/:id` | `/dashboard/customers/:id` | **Intentional exit:** Customer profile page |
| Estimate builder (`/dashboard/estimates/builder/:id`) | Back link (`All estimates`) | `/dashboard/estimates/builder` | Validated `?return=` URL (fallback `/dashboard/estimates/builder`) | Returns to originating step |
| Estimate builder | Ticket link | `/dashboard/tickets/:id` | `/dashboard/projects/requests/:id?return=...` (or `jobs/:id` if accepted) | Stays in Project Center |
| Project Center ticket detail (`/dashboard/projects/requests/:id`, `/jobs/:id`) | Back button & Breadcrumb | `/dashboard/projects` | Validated `?return=` URL with step label (fallback `/dashboard/projects`) | Preserves step & scroll |
| Project Center ticket detail | Delete ticket | `/dashboard/tickets` | Validated `?return=` URL (fallback `/dashboard/projects`) | Never drops to legacy Tickets |
| Project Center ticket detail | `TicketEstimatePanel` ("Open estimate →" / "Create estimate") | `/dashboard/estimates/builder/:id` | `/dashboard/estimates/builder/:id?return=<origin>` | Preserves round-trip context |
| Dashboard (`CommandBand`) | **Estimate Request** quick action | `/dashboard/tickets/new` | `/dashboard/projects/requests/new` | Native Project Center form |
| Topbar (`TopbarMenus`) | **+ New → Estimate request** | `/dashboard/tickets/new?workType=estimate_request` | `/dashboard/projects/requests/new` | Native Project Center form |

## Verification

- **Unit & rendered tests:**
  - `artifacts/api-server/src/lib/customerSelectability.test.ts`: 2/2 passed
  - `artifacts/highplains-crm/src/lib/ticketListReturn.test.ts`: 7/7 passed
  - `artifacts/highplains-crm/src/pages/ProjectCenterPage.rendered.test.tsx`: 15/15 passed
  - `artifacts/highplains-crm/src/pages/ProjectCenterFlow.rendered.test.tsx`: 7/7 passed
  - `artifacts/highplains-crm/src/components/estimates/TicketEstimatePanel.rendered.test.tsx`: 18/18 passed
  - `artifacts/highplains-crm/src/pages/EstimateBuilder.rendered.test.tsx`: 47/47 passed
- **Typecheck:**
  - `pnpm run typecheck:libs` (`tsc --build`), `@workspace/highplains-mobile`, `@workspace/mockup-sandbox`, `@workspace/scripts` passed cleanly.
  - Zero new TypeScript errors in any modified or newly created file in `@workspace/api-server` or `@workspace/highplains-crm` (pre-existing baseline errors in untouched files remain unchanged).

## Deviations / Notes
- Pre-existing unrelated test `EstimatesBoardPage.rendered.test.tsx` ("Send's needs-a-price path") already failed on `method: "hard_copy"` vs `"email"` prior to this slice; all 24 other tests in that suite (including all updated Project Center link assertions) pass.
- No database migrations were created and no customer rows were modified, merged, or deleted.
