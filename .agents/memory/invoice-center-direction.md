---
name: Invoice Center integration direction
description: Uploaded draft, locked business decisions, superseded invoice plans, and open review items.
---

## Current direction — November 25, 2026

Monthly billing review batches remain browser-orchestrated. Do not promise that
queued invoices continue sending after the page closes or introduce a background
queue to make that promise true.

**Why:** The approved review mockup contains an illustrative note claiming the
batch runs on the server, but the governing brief explicitly excludes a server
queue and requires bounded client requests plus leave/reload warnings. Individual
accepted requests retain the existing durable send/push recovery protections.

**How to apply:** Preserve the distinction between in-flight request recovery and
not-yet-started batch work in UI warnings, reports and later billing changes.

Change-order accounting and job lifecycle have different revision semantics.
The billing difference counts the newest active composition of each invoice
number once, including a revision draft instead of its issued predecessor.
The existing job/campaign mirrors keep the issued predecessor effective during
revision editing. A separately numbered supplemental draft is a new obligation,
so it returns the job to Ready to invoice through the existing lifecycle owner.

**Why:** Counting both revision rows duplicates the charge; treating an open
revision like a new supplemental would undo the explicitly preserved revision
workflow's job/campaign behavior.

**How to apply:** Reuse the appropriate projection rather than replacing both
with a single “live invoice” predicate. Do not add another job-status writer.
Downstream slices must use the merged predecessor's number guards, current-row
projection and revision lifecycle rather than private copies.

Each supplemental's mismatch check must use its own accepted version and the
predecessor billing cohort captured when that supplemental was created. Later
change-order obligations never enter an earlier supplemental's baseline;
revisions within a baseline invoice family still replace that family's amount.

**Why:** Subtracting all current invoices from an earlier accepted total makes
a valid earlier supplemental appear too large as soon as another is drafted.

**How to apply:** Preserve the invoice-owned cohort provenance through revisions
and test two successive supplementals in both issuance orders.

The expanded rules in `attached_assets/invoice-center-RULES_1_1795637545415.md` supersede the shorter rules upload. Required merge order is IC2 → IC3 → IC5 → IC6 → IC7 → IC8 → IC9 → IC10 → IC11, even where individual slices list fewer prerequisites.

Accepted-estimate invoices preserve the estimate's sections; other invoices group by category. Optional ticket-owned Quoted price supplies an initial draft snapshot, never an automatic later rewrite. PNC/1st Bank has no contracted snow; statements read QuickBooks-only invoices on both master and branch sub-customers and attach QuickBooks' own PDFs. The contract-billing QuickBooks service items have been created, but linkage remains an explicit setup step.

**Why:** The owner supplied expanded shared rules and fresh briefs for all remaining slices, resolving earlier grouping and statement questions and specifying a fully sequential rollout.

**How to apply:** Read the expanded rules and the relevant latest slice before implementation. Do not overlap slice execution or reinterpret the broader design's old open questions as unresolved where these rules answer them. Existing IC2 work is not to be duplicated or restarted.

The current rules and IC2 slice take precedence over the historical notes below. Read `attached_assets/invoice-center-RULES_1795635873170.md`, `attached_assets/invoice-center-slice-IC2-invoicing-hub-replit-prompt_1795635873171.md` and the broader v2.4 spec `attached_assets/Pasted--Invoice-Center-Integration-Design-Spec-Status-v2-4-Nov_1795635875195.txt`. The visual reference is `attached_assets/invoicing-hub-mockup_1795636097237.html`; its sample data and later-slice actions are not implementation scope.

Current locked decisions supersede older numbering/access/sending notes: the source determines MA (contract maintenance), SN (snow), or PR (project/manual/extra work), each starting at 1001; IrrigoPro alone owns IR. Irrigation on CRM project invoices uses PR. Admin, office and active billing-tagged users work invoices. Gmail through the shared M-family owns invoice sending, never SendGrid. Invoice discounts follow the labor-first/total-second estimate rules; gross subtotal and discounted pre-tax total are distinct.

**Why:** The owner supplied the updated rules, freshly scoped IC2 and interactive hub reference, and approved the bounded hub/editor implementation. Older notes below predate PR numbering, billing-tag access and the confirmed Gmail sender.

**How to apply:** Implement only the accepted slice; the master design is context, not authorization for all later slices. IC2 keeps push disabled, legacy billing unchanged and the new UI behind invoiceCenter. No publishing or production writes. Recheck open items against v2.4 instead of treating the historical list below as current.

## Historical context — superseded where inconsistent

Read `attached_assets/Pasted--Invoice-Center-Integration-Design-Spec-Status-Draft-fo_1793654380991.txt` before planning Invoice Center work. This November 2 upload supersedes the previous uploaded draft, refining PDF pagination. It is explicitly a draft for review, with identified locked decisions, not authorization to build or publish. It supersedes the earlier invoice-center brief and estimate-builder invoice trigger/push and Phase 5 slice list. Code baselines, migration numbers, and claims about existing features must be checked against current code.

**Why:** The user supplied a consolidated integration design rather than an implementation request.

**How to apply:** Preserve its review status; use freshly scoped slices only when requested. The referenced approved mockup is not itself included or verified by reading this text.

The draft records CRM ownership of invoice composition and billed amounts; QuickBooks owns tax, payment, AR and deposits, with explicitly managed CRM mirrors. Admin/office review before push. CRM sends its own branded PDF; QuickBooks must never email the customer. Paid state is read from QuickBooks, never manually set.

CRM numbers use maintenance MA and snow SN sequences; IrrigoPro alone owns IR. Mixed maintenance/snow sources split into separate drafts; irrigation within a CRM landscape job stays on MA. Issued corrections retain the number and update the same QuickBooks invoice in place, preserving revision history. Later accepted-estimate change orders offer a supplemental invoice instead of silently revising the original.

**Why:** These are the business decisions explicitly marked locked in the supplied design; avoiding duplicate charges and invoice-number collisions is central.

**How to apply:** Do not build competing numbering, payment ownership or email paths. Frozen accepted-estimate extended amounts must carry through unchanged. Reconcile sync and revision safety against the full draft before implementing.

The initial rollout is feature-flagged and preserves existing Invoice tickets until they drain. Manual use precedes contract billing and per-job feeder switch-over. No destructive schema cleanup is authorized. Statements/PNC master bill, snow-event feeding and webhooks are deferred. PDF/email payments are checks, ACH by arrangement only, with no online-payment link or published ACH details.

**Why:** The design requires a staged migration without disrupting current billing or creating unsupported payment paths.

**How to apply:** Retain existing ownership safety rules and require explicit approval for real pushes, sends or rollout. Open items include QBO category setup, custom-numbering confirmation, sender/reply-to, document business details/terms, and estimate PDF grouping; do not invent their answers.

The separately requested IC1 data-foundation brief takes precedence over the
broader draft wherever they conflict. Its quantity precision is `numeric(12,2)`,
not the master's `numeric(10,2)`. Source synchronization, monthly creation and
revisions are explicitly deferred; adding a document model does not transfer
legacy Invoice-ticket readers or writers before IC8.

**Why:** The user authorized only the fresh, narrower slice and explicitly
corrected the master design's scope and quantity precision.

**How to apply:** Read the attached IC1 brief when extending this foundation.
Do not treat the master's slice table or old commit references as approval to
switch existing billing ownership or implement later behavior.

The latest PDF rules require a footer line and document/customer/page-count text on every page, but mountains on the last page only (84 px tall, 60% opacity). Count pages in a first render pass, then apply the last-page mountains and page numbering in a second pass. Keep content at least 16 px above the final-page mountains and above the footer line on other pages. Mockups show separate fixed letter-size page artboards.

**Why:** The November 2 upload explicitly replaces the earlier ambiguous mountains/footer placement with page-specific requirements.

**How to apply:** Use these rules when implementing or reviewing the shared estimate/invoice PDF kit; preserve the other overflow, repeating-header and unsplit totals/payment requirements. This upload alone does not authorize changes to an active task.

Decision 14 (approved November 29, 2026): invoices and estimates share one line editor. Invoice drafts reuse the estimate line components and the estimate snapshot resolver, and add only invoice-specific behavior around them (category or section grouping, prefix limits and source protection).

**Why:** IC2's separate invoice line UI was a design miss that the owner found during live testing.

**How to apply:** Extend the estimate components with adapters or a shared module; never fork invoice-only copies. Leave estimate behavior unchanged.

Decision 18: fuel surcharge is an optional, manually chosen invoice charge, not part
of the quoted goods or accepted estimate. Contracts may permit 2.99% during high
fuel prices; that is an Add-editor suggestion, never an automatic billing default.

**Why:** The owner wants staff to decide when a contract's surcharge applies.
Charging it must not suggest the estimate changed or reduce a later change order.

**How to apply:** Keep full payable amounts separate from goods-only comparisons.
Do not introduce estimate surcharges, customer defaults, monthly-run defaults or
fuel-price automation without separate authorization.
