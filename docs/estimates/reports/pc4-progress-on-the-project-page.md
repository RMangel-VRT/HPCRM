# PC4 · Progress on the project page

**Nothing was published.** All work is in this development fork; no deployment was started or requested, and no data was seeded or changed. Billing math, the ledger and progress endpoints (PC1) and the customer page (PC5) are untouched.

## What changed

- **Progress card.** On a ticket with an accepted estimate, and on that estimate's accepted version, a Progress card sits directly above Project billing. It is built from the existing ledger query (`GET /api/estimates/:id/billing`) and PC1's progress fields, so it adds no request. It shows:
  - a header with "Last updated {date} by {first name}" (or "No progress recorded yet"), **Update progress** (admin and office only) and **Create invoice**;
  - at most one callout: green "{amount} of completed work isn't invoiced yet." with its own Create invoice button when work is ahead of billing, or neutral grey "Billed ahead of the work by {amount}. That's normal after a deposit." when billing is ahead (never on a closed project), or none when they are equal;
  - a Work complete bar and a Billed bar (paid, billed not paid, draft) with a legend, "Needs billing · Left to bill", and the Next visit line;
  - the lines grouped by section (complete to date as "1,200 of 1,850 LF" or "40%", a check on fully complete lines, value complete), collapsed after 8 lines;
  - progress history, newest 5 first with Show all. Invoice entries read "Billed on PR-####" and link to the invoice.
- **Step band.** Both pages open with the project's step band in its step colour (`--stage-*` tokens): crumb "Project Center › {step}", eyebrow "Step N of 5 · {step}" plus the Work sub-view (Ready to schedule / Scheduled / In progress), the project title, "customer · EST-#### vN · manager", and the step tracker. The existing ticket header stays below it. Users who can't open the Project Center see a plain crumb and no tracker.
- **Next visit.** "Next visit: Thu, Dec 17 · Crew 1 · Open in Scheduling" links to Scheduling on that visit's week (`?week=` Monday). With no visit it reads "Not scheduled · Schedule it". It is hidden on closed projects.
- **Update progress dialog.** Lines are grouped by section, each showing its estimate figure ("1,850 LF @ $18.00 = $33,300.00"). Counted lines take a quantity ("of 1,850 LF") and lump sums take a percent; there is Mark 100% per line and Mark section 100% per section. A line set below what's already billed shows an amber warning (still savable). There is an optional note (500 characters) and a live footer: work complete (and %) · billed · draft (when there is one) · needs billing. Save is disabled when nothing changed or an input is blank. It sends only changed lines to `POST /api/tickets/:id/progress` on the ticket page or `POST /api/estimates/:id/progress` on the estimate page, then refreshes the ledger, Project Center and Project Center counts. Server error codes (including `LINE_NOT_ON_ESTIMATE` and `QUANTITY_OVER_LINE`) show in plain words.
- **Bill dialog starts from recorded progress.** In "Complete to date" mode each line starts at the highest of what's billed, recorded progress and the open draft's figure. A line recorded at 80% with 40% billed starts at 80%.
- **Wording.** Bill buttons read "Create invoice", "Create invoice (updates draft PR-####)", "Create deposit invoice", "Create final invoice", "Create next invoice" and "Create next invoice (open draft PR-####)". Progress-billing text says "Complete" instead of "Done" ("Complete to date", "Value complete", "Mark 100% complete"…), with matching Spanish ("Crear factura", "Completado a la fecha"). Newly rendered progress invoice PDFs print "Complete to date: 60%". Issued PDFs are stored bytes and are returned unchanged.
- Colours use tokens only (no new hex).

### Differences from the slice text

- **Next visit lives in the Progress card.** The ticket page has no At a glance panel, so the line sits under the bars in the card on both pages.
- **No manager on the estimate page band.** The estimate page has no project-manager source, so its band description is "customer · EST-#### vN". The ticket page band uses the ticket's assignee name.

## Screenshots

The development database has no admin sign-in or representative project data, and no data was seeded. The screenshots come from the real running CRM dev server in Chromium, with `/api/auth/me` answered as an admin and the ticket, invoice-source, ledger, company-user and scheduling-queue endpoints answered by a read-only fixture (a Westfield Condos irrigation project, EST-1077 v2, with a 25% deposit PR-1031 and a progress invoice PR-1044). Every other API call was answered empty and writes were refused.

| View | Image |
|---|---|
| Ticket page: step band and Progress card with the green callout (work ahead of billing) | ![](assets/pc4/ticket-band-and-green-callout.jpg) |
| Progress card with the neutral callout (deposit sent, no progress yet; "Schedule it") | ![](assets/pc4/card-neutral-billed-ahead.jpg) |
| Update progress dialog: Mainline changed to 1,500 LF, Laterals lowered to 20% below the 40% already billed (amber warning), note and live footer | ![](assets/pc4/update-progress-dialog.jpg) |
| Create invoice dialog starting from recorded progress: Mainline starts at 1,200 LF (recorded 64.9%, billed 25%); Valves at 18 of 24 | ![](assets/pc4/bill-dialog-from-recorded-progress.jpg) |

## Tests

New — `ProjectProgress.pc4.rendered.test.tsx` (13):
- Card: green callout with amount, both Create invoice buttons, bars, grouped lines (quantity, percent, check), history (5 then all, "Billed on PR-1044", note) and Next visit linking to `?week=2026-12-14`; neutral callout after a deposit with no progress (grey class, exact text) and "Schedule it"; no callout when work equals billed; Update progress hidden for a billing-tagged non-office user; nothing rendered or requested without billing access.
- Step band: step colour token, eyebrow with Work sub-view, description, crumb link and tracker.
- Dialog: counted and lump-sum bodies; Save disabled with no changes; only changed lines posted (quantity vs percent) with the note; live footer; ledger, Project Center and counts queries invalidated; estimate-page route with Mark section 100%; amber below-billed warning still savable; error code in plain words.
- Bill dialog: a line recorded at 80% with 40% billed starts at 80% (1,480 of 1,850 LF); a line with no progress starts at 0.
- Wording: no "Done to date", "Value done" or standalone "done" anywhere in English `projectBilling` strings, no "Avance a la fecha" in Spanish; Create invoice labels on every bill button.

Updated:
- `ProjectBilling.pb2.rendered.test.tsx`: "Create next invoice" and "Crear factura de depósito".
- API `invoiceProgress.test.ts`: the progress line reads "Complete to date: 60%".
- API `invoiceProgressPdf.integration.test.ts`: new renders print "Complete to date"; a new freeze check confirms a stored legacy PDF (with the old "Done to date" line) is returned byte-for-byte.

Results:
- `src/components/projectBilling` (CRM): 2 files, 23 tests passed.
- API `invoiceProgress.test.ts`: 8 passed. API `invoiceProgressPdf.integration.test.ts`: 1 passed (real database and Chromium).
- Full CRM suite: 2,366 passed, 51 failed in 20 files. The same 20 files fail with the same 51 tests on an unchanged copy of the code before this slice (scheduling, snow, contracts, settings, QuickBooks and others); none involve project billing.
- Typecheck: the CRM reports the same 205 errors as the unchanged copy, with none in the new or changed project-billing files. The API server's existing errors are unchanged and none are in the PDF files.
