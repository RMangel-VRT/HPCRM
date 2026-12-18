# PC5 · Customer Projects page

**Nothing was published.** All work is in this development fork. No deployment was started or requested, and no data was seeded or changed. The proposals tables, proposal files, the proposals endpoint and its query keys, the ticket page's linked-proposals list, the Project Center page and parent-customer pages are untouched.

## What changed

- **Page key.** The customer page `proposals` is now `projects` ("Projects" / "Proyectos"). It keeps the same place in the Sales & money group, the same privileged access, and still doesn't appear on parent customers.
- **Old links.** `?tab=proposals` redirects to Projects › Past proposals and `?tab=visual-scopes` redirects to Projects › Visual scopes. Other query parameters are kept.
- **Projects view (default).** It uses PC1's projects list filtered to the customer (`GET /api/projects?customerId=`) and PC2's figures, colours and wording:
  - three tiles: Active projects, Needs Billing (lit green when above $0) and Left to bill, all counting open projects only;
  - a compact table with Project (title plus `EST-#### vN`, which opens the project's billing panel), Value, Work complete bar and %, Billed bar and %, Needs billing (amount plus **Create invoice**, or "—") and a step chip. Each row has a 4px left edge in its step colour (`--stage-*` tokens only);
  - PC2's row order, with closed projects last and muted;
  - an "Open in Project Center" link, and an empty state when the customer has no projects;
  - a plain notice when Invoice Center is off, and an error notice with Retry.
- **Worksheets and Visual scopes** moved across unchanged.
- **Past proposals** appears only when the customer has proposals. It shows the existing read-only list (with no New proposal action) under the note "Proposals are retired. These are kept for reference." If an old link asks for Past proposals and the customer has none, the Projects view opens instead.
- **Badge.** The rail badge counts the customer's projects with money waiting (Needs billing above $0).
- **Dashboard.** "{{count}} projects have completed work not billed" (linked to Projects) replaces the draft-proposals attention item.
- **Strings.** New en and es strings were added. Unused proposal strings were removed: the New proposal label, the open-proposal row label, the proposal status labels and the draft-proposals attention text.

### Differences from the slice text

- **Open work no longer lists open proposals.** The dashboard's Open work card used to mix open proposals in with tickets. Proposals are retired, so the card now lists tickets only, and its empty text reads "No open tickets."
- **Old worksheet and scope links keep their view.** `?tab=proposals&view=worksheets` (or `scopes`) opens Projects › Crew worksheets (or Visual scopes) instead of Past proposals, so links bookmarked before this change still land on the same list.

## Screenshots

The development database has no admin sign-in or representative project data, and no data was seeded. The screenshots come from the real running CRM dev server in Chromium. `/api/auth/me` was answered as an admin. The customer, customer projects, customer proposals and QuickBooks card endpoints were answered by a read-only fixture: Westfield Condos with four projects (one with money waiting, one closed) and two old proposals. Every other API call was answered empty and writes were refused.

| View | Image |
|---|---|
| Projects page for a customer with past proposals: tiles, table, Create invoice, closed project last and muted, badge 1 | ![](assets/pc5/projects-with-past-proposals.jpg) |
| Projects page for a customer without past proposals (no Past proposals view) | ![](assets/pc5/projects-without-past-proposals.jpg) |
| An old `?tab=proposals` link opening Projects › Past proposals, with the retirement note | ![](assets/pc5/past-proposals-view.jpg) |
| Dashboard with "1 project has completed work not billed" | ![](assets/pc5/dashboard-attention.jpg) |

## Tests

New in `CustomerDetail.pc5.rendered.test.tsx` (12 tests):
- **Links:** the rail shows Projects before Contracts and has no Proposals page. `?tab=proposals` opens Projects with Past proposals selected. `?tab=visual-scopes` opens Projects with Visual scopes selected.
- **Access:** the field, field_manager and crew_supervisor roles get the not-available page and no Projects rail item.
- **Projects view:** a 3-project fixture (one with money waiting, one closed) shows Active 2, a lit Needs Billing tile, the Left to bill tile, row order with closed last and muted, the Create invoice href `/dashboard/tickets/t-a?bill=work#project-billing`, row links to the ticket or estimate billing panel, "—" with no button when nothing is waiting, `EST-0101 v2`, step chips, the Open in Project Center link and badge 1. With no projects, it shows the empty state and no badge.
- **Past proposals:** hidden when there are none, and an old link falls back to Projects. When proposals exist, the list is read-only and shows the retirement note.
- **Dashboard:** the attention item shows for 1 project with money waiting and links to Projects. The draft-proposals item and open-proposal rows are gone. There is no item when nothing is waiting.

Updated:
- `CustomerSubNav.test.tsx` covers the page order, the Sales & money group and privileged pages using `projects`, plus the alias cases (`tab=proposals` → `tab=projects&view=past-proposals`, `tab=visual-scopes` → `tab=projects&view=scopes`, and old worksheet links).
- `dashboardModel.test.ts` covers the `unbilled` item from projects and confirms `drafts` is gone.
- `customerBadges.test.ts` covers the money-waiting count.
- `CustomerDetail.cp2.rendered.test.tsx`, `CustomerHeader.cp3.test.tsx` and `cp4.acceptance.rendered.test.tsx` now use the Projects key and page.

Results:
- Customer page and Project Center tests (`src/components/customer`, `src/pages/CustomerDetail*`, Project Center): 240 passed. The 2 failures are the existing services tests in `CustomerDetail.cp3` and `cp4.acceptance`, which fail the same way on an unchanged copy of the code.
- Full CRM suite: 2,378 passed and 51 failed in 20 files. These are the same 20 files and 51 failures recorded before this slice (PC4 report): scheduling, snow, contracts, settings, QuickBooks and others.
- Typecheck: the CRM reports the same 205 errors as before, none of them in new or changed files.
