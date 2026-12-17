# Project Center PC0 — stage colours across the app

Colour-only slice. No data, routes, API shapes, wording or behaviour changed.
**Nothing was published.** All work is in the development workspace and reaches the live app only after merge and a separate publish by the owner.

## What changed

| Job step | Token | Light | Dark | Used by |
|---|---|---|---|---|
| Requests | `--stage-requests` | `#ad2169` | `#f47eb7` | Estimate Request at status `new` (`--tt-request`) |
| Estimates | `--stage-estimates` | `#a65a00` | `#ffa757` | Estimate Request being priced (`--tt-estimate`) |
| Work | `--stage-work` | `#005caa` | `#65b2ff` | Projects, approved Estimate Requests, won estimates (`--tt-project`) |
| Needs Billing | `--stage-billing` | `#15803d` | `#65d894` | Invoices (`--tt-invoice`) |
| Closed | `--stage-closed` | `#5b6470` | `#afbac7` | (for PC2+) |
| Tools | `--tool-catalog` / `--tool-settings` | `#6f6556` / `#4b5563` | `#c9bfae` / `#aab3bf` | (for PC2+) |
| Draft money | `--money-draft` / `--money-draft-2` | `#a8790d` / `#d9b35a` | `#e2b84f` / `#8a6a1c` | Project billing draft tile, bar segment and legend |

Other type hues: RFP is now purple (`#6536b4` / `#b49aff`), Task (`--tt-extra`) is now teal (`#0f766e` / `#5eead4`). To-Do and the fallback hue are unchanged. The `--ts-*` status dot scale and `--est-warn` warnings are unchanged.

- The `.opportunity-won` colour override was removed; the class stays on the won row, which now shows Work blue like every other project.
- New helper `typeHueVarFor(type, statusKey)` in `shared/ticketVisuals.ts`: an Estimate Request at `new` returns `var(--tt-request)`; everything else returns `typeHueVar(type)` exactly as before.
- Draft amber now has one owner: the hard-coded `#a8790d` / `#d9b35a` in the project billing panel (and the same stripes in `ProjectBillingInvoiceBox` and `ProjectsInProgressPage`) read `--money-draft` / `--money-draft-2`. Light mode looks identical; dark mode uses the dark draft values from the slice.

### Call sites using the stage-aware hue

As listed in the slice: `TicketIdentity` (`ticketHue` and `TicketTypeBadge`), `SchedulingCards` (queue and visit cards), `TicketDetail` (header and linked-ticket dots), `TicketLinkDisplay`.

Also passed the status at other places a job appears, so a new request is magenta everywhere: the Tickets list cards and badges, My Tickets board, `TicketCard`, and the opportunity board.

Places without a status: Scheduling queue items and invoice parent summaries carry no status in their payloads, so they call `typeHueVarFor(type, null)` and keep the type hue. Queue items are always approved work (Project) or Tasks/To-Dos, so this does not hide a Requests colour in practice. The Scheduling legend stays on `typeHueVar`, because it shows types, not steps.

### Reader checks

- `DisplayStatusBadge` reads only the `--ts-*` scale — unchanged.
- `InvoiceSourceJob` labels the source job with `--tt-project` — now Work blue, which is correct for an invoiced job.
- `EstimateIdentityHeader` uses the Estimate Request hue without a status — copper, correct for the estimate builder (Estimates step).
- `RfpStepLadder` uses the RFP hue for completed steps — now purple; contrast holds with `--tt-on-hue`.

## Screenshots

Captured by rendering the real CRM components with fixture data (same harness style as the rendered tests) and screenshotting them in Chromium with the app's compiled CSS, in light and dark. "Before" was captured from the same code with this slice's changes reverted. The development database's company only has To-Do tickets, so a signed-in live session could not show these cases without seeding data; no data was seeded.

| View | Light before | Light after | Dark before | Dark after |
|---|---|---|---|---|
| Tickets list | ![](assets/pc0/tickets-list-light-before.jpg) | ![](assets/pc0/tickets-list-light-after.jpg) | ![](assets/pc0/tickets-list-dark-before.jpg) | ![](assets/pc0/tickets-list-dark-after.jpg) |
| Estimate Request at New | ![](assets/pc0/ticket-request-new-light-before.jpg) | ![](assets/pc0/ticket-request-new-light-after.jpg) | ![](assets/pc0/ticket-request-new-dark-before.jpg) | ![](assets/pc0/ticket-request-new-dark-after.jpg) |
| Estimate Request being priced | ![](assets/pc0/ticket-request-pricing-light-before.jpg) | ![](assets/pc0/ticket-request-pricing-light-after.jpg) | ![](assets/pc0/ticket-request-pricing-dark-before.jpg) | ![](assets/pc0/ticket-request-pricing-dark-after.jpg) |
| Approved project | ![](assets/pc0/ticket-approved-project-light-before.jpg) | ![](assets/pc0/ticket-approved-project-light-after.jpg) | ![](assets/pc0/ticket-approved-project-dark-before.jpg) | ![](assets/pc0/ticket-approved-project-dark-after.jpg) |
| RFP | ![](assets/pc0/ticket-rfp-light-before.jpg) | ![](assets/pc0/ticket-rfp-light-after.jpg) | ![](assets/pc0/ticket-rfp-dark-before.jpg) | ![](assets/pc0/ticket-rfp-dark-after.jpg) |
| Task | ![](assets/pc0/ticket-task-light-before.jpg) | ![](assets/pc0/ticket-task-light-after.jpg) | ![](assets/pc0/ticket-task-dark-before.jpg) | ![](assets/pc0/ticket-task-dark-after.jpg) |
| Scheduling cards (queue + visits) | ![](assets/pc0/scheduling-cards-light-before.jpg) | ![](assets/pc0/scheduling-cards-light-after.jpg) | ![](assets/pc0/scheduling-cards-dark-before.jpg) | ![](assets/pc0/scheduling-cards-dark-after.jpg) |
| Estimates board (All, incl. won) | ![](assets/pc0/estimates-board-light-before.jpg) | ![](assets/pc0/estimates-board-light-after.jpg) | ![](assets/pc0/estimates-board-dark-before.jpg) | ![](assets/pc0/estimates-board-dark-after.jpg) |

What to look for: the New request moves from purple to magenta and the priced request from purple to copper; RFPs move from magenta to purple; Tasks from copper to teal; the won row on the estimates board moves from teal to Work blue; approved projects and To-Dos keep their colours.

## Tests

New:
- `src/stageTokens.test.ts` — every stage, tool, draft and `--tt-*` token has the agreed value in both `:root` and `.dark`; the `--ts-*` scale is unchanged; the won override is gone.
- `src/shared/ticketVisuals.stageHue.test.ts` — `typeHueVarFor`: request hue at `new`, estimates hue at `estimating` and other early/unknown keys, project hue once approved, other types unchanged at `new`.

Updated colour assertions:
- `TicketDisplayIdentity.rendered.test.tsx` — `new` moved out of the "keeps estimate hue" cases into its own Requests-hue case; title wording now says Work blue.
- `SchedulingCards.rendered.test.tsx` — visit rails at `new` / `estimating` / approved.
- `ProjectBilling.pb2.rendered.test.tsx` — draft segment and tile read the draft tokens.
- `TicketDetail.visits.rendered.test.tsx` — title wording only (assertions already used `--tt-project`).

There are no image snapshot files in the project; colour "snapshots" are these inline assertions.

Results (CRM Vitest, colour-related set of 15 files): **290 passed, 9 failed**. The 9 failures (8 in `BidsBoardPage.rendered.test.tsx`, 1 in `EstimatesBoardPage.rendered.test.tsx`, the "Send's needs-a-price path" case) fail identically on the code before this slice and are not colour-related.

The whole CRM suite (204 files) did not finish inside this workspace's time limits, so these results cover the 15 colour-related files listed above. The project's configured completion checks run separately at merge.

TypeScript: the CRM typecheck reports the same 205 existing errors before and after this slice (identical error list); this slice adds none.
