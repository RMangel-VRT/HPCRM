# Project header at narrow widths: verification

## Change
- `StepBand.css`: the 900px window query is now a `step-band` container query at 760px; the eyebrow can wrap as a box.
- `TicketDetail.tsx` with `ticketIdentityHeader.css`: below 640px of header width, text back buttons take their own row and the title may run to three lines. DOM order, test IDs and handlers are unchanged.
- Deviation: the ticket tab row now wraps. It overflowed a 375px page by 124px on every ticket type, which failed the no-horizontal-scrolling acceptance check.

## Browser check
Chromium against the running CRM dev server, with every `/api` request answered by made-up fixtures (no project data read or written). Title: "Coloradoscape Conversion - Areas D-G (136th & Colorado)".

- 1,100px, sidebar open and collapsed: one-line step label, two-line band title, tracker below the description, full ticket card title.
- 1,600px: wide band and single-row ticket header.
- 375px: no page-level horizontal scroll on job, task, RFP, All projects, Estimates or new request. Besides the tracker, the existing Project Center menu strip, workflow strip, RFP progress ladder and projects table scroll inside their own boxes.
- Dark mode, ordinary task and RFP ticket: no regressions seen.
- At 375px an ordinary task's long title is still cut after three lines, the limit the requirements set.

## Tests
StepBand, Project Center, Estimate, TicketDetail and ProjectProgress suites: 464 passed, 10 failed. The same 10 (EstimateSettings and EstimatesBoardPage) failed before the change. TypeScript errors were compared before the tab-row edit and were unchanged.
