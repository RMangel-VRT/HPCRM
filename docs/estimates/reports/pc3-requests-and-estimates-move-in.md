# PC3 · Requests and Estimates move in; the Tickets list thins out

**Nothing was published.** All work is in this development fork; no deployment was started or requested. No data, statuses or estimate lifecycle behaviour changed, and `GET /api/estimates/board`, `/api/tickets` and the server classifier are untouched.

## What changed

- **One menu for every estimates page.** The board, the estimate list, Hardscape, Irrigation (both the page and its denied state), Services, Equipment & fees, Labor & rates, QuickBooks setup and the plant pages (through `WorkPageLayout`) now render `ProjectCenterRail` with their existing keys. The `EstimatesRail` component is deleted; `estimatesRailSections`, the path constants, `plantRailKey` and `isEstimatesHubPage` remain in `estimatesRail.tsx`. No URLs changed, so there are no redirects.
- **Board split, `?stage=`.** `requests` keeps rows in board stage `new`; `estimates` keeps `estimating · proposal · sent · decision`. The filter runs on the client before anything is counted, so the summary line, action cards, scope counts and the "out with customers" total follow it. With a stage set, the Won scope is hidden and the page opens with the step band (Requests in `--stage-requests`, Estimates in `--stage-estimates`) carrying the eyebrow, title, description and step tracker in place of the old eyebrow and heading. The menu highlights `requests` or `estimates`. With no parameter (or an unknown value) the page is exactly as before, so the dashboard Estimates tile count still matches.
- **Estimate list, `?status=`.** The list starts from `open · sent · accepted · declined · void` (anything else means all) and writes each change back with `replace`. The menu highlights `est_drafts`, `est_sent`, `est_accepted`, `est_declined`, or `estimates` for none/void. The page opens with the Estimates step band titled by the filter, for example "Estimates · Drafts" or "Estimates · Sent, waiting".
- **Thinner Tickets list.** All tickets drops every ticket whose stored type is the seeded Estimate Request type (`isSeededTicketType(…, "estimate_request")`, never a name match), including approved ones that display as Project. This happens before sections, counts, completed paging, select-all and batch actions. The Estimate Request work-type option and the Estimate Request and Project type pills are gone, and a muted line reads "Estimate requests and projects live in the **Project Center**" with a link to `/dashboard/projects`. My Tickets, the dashboard My Tickets tile, Scheduling, search, the customer Tickets page and the tickets API are unchanged.
- **Ticket page return.** On an Estimate Request ticket the back button reads "← Project Center" ("← Centro de proyectos") and goes to `/dashboard/projects`; the first breadcrumb is "Project Center". RFP returns are unchanged.
- **Strings.** New text has English and Spanish entries (`tickets.projectCenterNote`, `tickets.projectCenterNoteLink`, `ticketDetail.backToProjectCenter`). Colours use tokens only.

### One deliberate difference from the slice text

The Project Center return link and breadcrumb on the ticket page appear only for admin and office users, the only roles that can open the Project Center. Other roles who can see an Estimate Request ticket keep today's back button and Tickets breadcrumb rather than a link to a page that would deny them.

## Screenshots

The development database has no admin sign-in or representative estimate data, and no data was seeded. The screenshots come from the real running CRM dev server in Chromium, with `/api/auth/me` answered as an admin and the board, estimate list, tickets, ticket types/statuses, Project Center counts and scheduling-queue endpoints answered by a read-only fixture. Every other API call was answered empty and writes were refused.

| View | Desktop (1440px) | Narrow (390px) |
|---|---|---|
| Requests (`?stage=requests`) | ![](assets/pc3/requests-desktop.jpg) | ![](assets/pc3/requests-narrow.jpg) |
| Estimates (`?stage=estimates`) | ![](assets/pc3/estimates-desktop.jpg) | ![](assets/pc3/estimates-narrow.jpg) |
| Estimates · Sent, waiting (`?status=sent`) | ![](assets/pc3/estimates-sent-waiting-desktop.jpg) | ![](assets/pc3/estimates-sent-waiting-narrow.jpg) |
| Tickets list with the Project Center note | ![](assets/pc3/tickets-note-desktop.jpg) | ![](assets/pc3/tickets-note-narrow.jpg) |

## Tests

New:
- `EstimatesBoardPage.rendered.test.tsx` › "Project Center stage split" (4): a fixture with rows in every stage. With no parameter the board is unchanged (Won scope, 10 rows, the original summary). `?stage=requests` shows only `new` rows with its own summary, scope and bucket counts and the Requests highlight. `?stage=estimates` shows the four middle stages, hides Won and recomputes the totals. An unknown stage means the whole board.
- `EstimateBuilder.lifecycle.rendered.test.tsx` › list filters (4): `?status=sent` starts filtered (request, chip, band title, `flow-est_sent` current); each change rewrites the URL with replace (one history entry) and moves the highlight; void and all fall back to `estimates`; Drafts, Declined and unknown values title the band correctly.
- `TicketsList.projectCenter.rendered.test.tsx` (6): an Estimate Request in `new`, an approved one shown as Project, a To-Do and a Contract task. Only the last two show; Open count, select-all and completed paging exclude estimate requests; no Estimate Request work-type option or Estimate Request/Project pills; the note and link in English and Spanish; My Tickets with the same fixture still shows all four.
- `estimatesRail.test.tsx` › "the Estimates menu is retired" (10): every former page renders `ProjectCenterRail` with its key; the component is gone, its helpers remain, and no source file references it.
- `TicketDetail.visits.rendered.test.tsx` › "Project Center return" (3): back button and breadcrumb in English and Spanish; a role without the Project Center keeps the ordinary back button and Tickets breadcrumb.
- `DisplayTypeFilters.rendered.test.tsx` (2): All tickets hides every estimate-type ticket by stored type, drops their pills and keeps no Estimate column on the type board.

Updated:
- `estimatesRail.test.tsx`: plant-page checks now expect the Project Center menu ("Project Center navigation", `flow-*` testids, `aria-current="page"`). The auth mock gained the `accessRole` the plant routes already required, which also fixes 4 plant cases that failed before this slice.
- `HardscapeCatalog`, `IrrigationCatalog`, `QuickBooksSetup.contract`, `EstimateBuilder.rendered`, `EstimateBuilder.slice35`: `flow-*` testids, the Project Center menu mock, and fetch mocks that ignore the menu's own count request. The Irrigation auth mock gained `accessRole`; its 16 tests failed on an untouched HEAD copy and now pass.
- `DisplayTypeFilters.rendered.test.tsx`: display-type pill tests run on My Tickets, where the Estimate Request and Project pills still exist.
- `BillingHandoff.rendered.test.tsx`: the approved-estimate Tickets layout cases now check that All tickets leaves those tickets to the Project Center.

Results:
- Touched test files: 387 passed, 1 failed. The failure ("Send's needs-a-price path…", `hard_copy` vs `email`) fails identically on an untouched HEAD copy.
- Full CRM suite: 2,353 passed, 51 failed in 20 files. The untouched HEAD copy fails 71 tests in 26 files, and every one of the 51 failures appears there with the same name (settings navigation, contracts, snow, scheduling, statements, Bids board, estimate settings and others). This slice adds no new failures; the difference is mainly the 16 Irrigation and 4 plant-menu cases now fixed (a few HEAD-copy files that failed to load there, such as Mentions and LoginReturn, load in the working tree).
- Typecheck: no new diagnostics. The only CRM diagnostics in touched files (`TicketDetail.tsx` document map parameters and a `HardscapeCatalog` test route helper) exist unchanged on HEAD; the API package carries the same pre-existing diagnostics as before.
