# CI1 — Contract billing integrity

## Scope and release boundary

Implemented the approved CI1 plan and the supplied November 30, 2026 brief in the existing CRM/API.
This is implementation and Development verification only. Nothing was published. No Production
queries, customer corrections, data backfill, QuickBooks requests or email sends were performed
for this slice. The named Production examples remain an owner-directed, post-publication check.

The user explicitly accepted the existing root typecheck baseline and requested no unrelated
type-error cleanup.

## Behavior delivered

- Pattern expansion stops at the actual service end month. Annual contract value and annual
  fees retain the full twelve-month commercial pattern.
- Shared payment replacement validates the season window. Explicit pre-start authorization
  remains limited to the authorized start month and up to two preceding months.
- Shared season writes use the generalized correction-date overlap rule. Pending/in-effect
  seasons in one agreement cannot overlap; errors identify the conflicting season and dates.
- In-effect customer/component/month conflicts across agreements are rejected under the
  existing company serialization gate. Both concurrent signing and payment edits are covered.
  Authorized pre-start closing-month overlaps remain writable and visible as warnings.
- The common revenue reader excludes unauthorized outside-window rows without deleting them.
  Season Payments shows the retained rows as “Outside this season — not billed”.
- Monthly billing holds conflicting unbilled rows as `schedule_conflict`, with the requested
  copy. Existing invoice claims and sent/already-billed handling retain their precedence.
- Admin/office can end a started signed/active/renewed season early, with the existing
  non-renewal reasons, optional competitor/note and optional customer inactivation.
  The transaction preserves worked status and annual commercial values, records original
  dates in history and removes only later unbilled obligations. A live claim prevents the
  whole action, including its history, from committing.
- Undo restores original dates/outcome fields, not removed payment obligations. Any successor
  or customer inactivation attributable to this action blocks undo. The ordinary non-renewal
  undo endpoint cannot bypass this action.
- If undo leaves missing dated obligations, editable pattern seasons expose a separately
  confirmed “Restore missing pattern payments” action. It submits the unchanged full pattern
  through the existing payment endpoint; no amount change or mode switch is needed. Existing
  row IDs and live invoice protections remain authoritative.
- Early ending explicitly refuses while a later draft/sent season remains unresolved. The
  error names that pending season and dates. Resolve it through the existing status workflow
  before retrying; this action does not silently close RFP work or acquire RFP locks after
  taking the company gate.
- A company-scoped read-only integrity endpoint supplies all five requested finding kinds:
  outside-window payments and exclusion state; collisions; worked lost/cancelled seasons;
  internal in-effect coverage gaps; signed non-T&M seasons with no payment rows.
- Contract Center attention and Monthly contract billing expose findings and season links.
  Failure to load the monthly warning is shown explicitly with Retry, not as zero problems.
  The ended-early badge, dialog, warnings and related UI copy support English and Spanish.

## Owners, writers and compatibility

The existing agreement/company locking protocol and billing-row identity-preserving replacement
remain authoritative. Create, ordinary edits/corrections, status transitions, renewal,
changing-renewal, CSV/audit import and Copy now reach the common guards. Audit replacement/removal
is also refused when it would remove live claimed billing rows. Known safe validation messages
are returned from import execution; arbitrary database/storage exceptions are still withheld.

`agreement_terms.payment_pattern` is an intentional additional nullable JSONB field beyond the
two requested ended-early fields. It owns the complete annual pattern; actual dated obligations
remain owned by `term_billing_months`. Without that distinction a clipped four-month season
cannot preserve its original twelve-month fee math, editor defaults, exports or renewal.
Legacy NULL patterns use original stored rows where recoverable; there is no inferred backfill.
The ownership map documents this distinction.

Pattern editor defaults prefer that full pattern and otherwise use the complete legacy stored
rows, not a filtered billing projection. Explicit editor defaults omit excluded invalid rows.
Exports and renewal fee carry use the complete pattern when present.

Original end date and previous non-renewal fields are stored in attributed term history using
the `CI1 end early:` event prefix. They are not new independently maintained commercial facts.
Worked status is never rewritten to lost/cancelled by the new action.

## Migration and schema evidence

- Added `.migration-backup/migrations/0113_term_ended_early.sql`.
- Adds nullable `ended_early_on`, `ended_early_reason` and `payment_pattern`, guarded by
  `IF NOT EXISTS`; no row update/backfill.
- New `agreement_terms_ended_early_pair_v1_check` explicitly permits either both NULL or both
  NOT NULL. Real PostgreSQL tests reject each one-sided NULL case.
- Mirrored columns and pairing check in the API/database and CRM schema declarations.
- Applied through the existing strict Development migration runner: one migration applied.
- The existing `schema-drift` workflow passed required extensions, declared columns, required
  SQL-object checks and disposable declaration/catalog parity. No validation was disabled.
- No startup DDL, custom production runner, extension, or new SQL-only object was introduced.

## Verification

Logs are retained under ignored `generated-artifacts/ci1/`.

| Check | Result |
| --- | --- |
| Library type build | Passed |
| Core service, lifecycle, Copy, audit/renewal unit, monthly and new real-DB integrity batch | 390 passed |
| Final CI1 real-DB lifecycle suite | All 14 cases passed across the full run and final focused rerun |
| Opt-in payment/CSV, audit, renewal, changing-renewal and non-renewal real-DB suites | All cases passed across the final scoped runs; see detail below |
| Contract Center CRM suite | 16 files, 169 passed |
| New integrity/end-early/confirmed restoration rendered tests | 12 passed |
| Combined affected frontend suites | 76 passed, overlapping the two rows above |
| Root `pnpm run typecheck` | 576 existing diagnostics before and after; no new file/error-code diagnostics |
| Standalone CRM typecheck comparison | Existing output unchanged at 189 lines |
| Schema validation and real API build/start | Passed |
| Signed-in browser journey | Passed, including reload and dates-only undo |
| Whitespace/conflict-marker check | `git diff --check` passed |

The first broad integration run exposed old fixture assumptions: fake request users lacked the
canonical access role, and successive independent renewal examples seeded duplicate live
obligations for the same fixture customer. Tests now use the real role field and isolate those
examples rather than weakening the production guards. Older frontend save tests also counted
read-only GETs as writes; their exact payload/no-write assertions now count mutations only.

The import batch then passed 52/53; its sole remaining audit assertion expected more than 17
rates despite the uploaded fixture containing 17. It now verifies every uploaded rate key.
The subsequent acceptance batch passed that entire audit suite and 257/258 cases overall.
The last case attempted to create a successor *after* marking its source not-renewing; the
existing non-renewal guard correctly rejected it. The corrected test creates the successor
first, ends the source early and verifies undo is blocked. That focused rerun passed.
The batch counts above overlap and must not be added together.

New real-DB coverage includes short-pattern annual/fee preservation; date expansion and renewal;
same-agreement overlap; concurrent cross-agreement signing; legacy read exclusion and unchanged
stored rows; collision holds and authorized pre-start warnings; role/company/date validation;
all five integrity finding types; billed-row atomic refusal; success after draft cancellation;
undo without recreated rows; successor/inactivation refusal; migration replay and NULL safety.

The signed-in browser used a disposable company and account only:

1. Confirmed the outside-window row was labelled not billed.
2. Submitted the early-end dialog with customer inactivation unchecked.
3. Verified Ended early, preserved raw active status, annual value and twelve-month pattern.
4. Reloaded and confirmed persistence.
5. Undid the action and confirmed the original end date, exactly the same retained payment IDs
   and count, and no recreated obligations.

The browser reported no journey errors. Its fixture and two fixture remnants from the initial
timed-out test run were removed after verification. No real account password was changed.

## Final lifecycle review

Final review found that displaying a retained full pattern made an unchanged editor unable to
restore deleted dated obligations after undo. The confirmed restoration action above closes
that gap. A rendered End → Undo → Restore test verifies no request before confirmation, then
the unchanged original pattern/fee payload and company header. A refusal test verifies the
live-billing error remains visible. A real-DB API test verifies those unchanged values recreate
only the missing obligations while retaining the existing payment IDs and annual values.

Review also found the risk of leaving pending successors open after non-renewal. The explicit
pending-season refusal above preserves the existing RFP/status lifecycle without broadening
this action. New draft/sent integration cases verify atomic refusal, ordinary resolution,
successful retry, refusal to sign the closed successor, and customer inactivation once no open
business remains. These extend the real-DB CI1 suite to fourteen cases.
The expanded full run passed eleven cases. The other three were corrected fixture assertions
(the pattern is an array, customer state is `status`, and a sent renewal resolves through Lost,
not the draft-only Cancelled transition); their final scoped rerun passed all three.

The existing 169-test CRM suite passed again after these changes. The signed-in browser journey
was not repeated: the additional confirmed write is verified by rendered request assertions
and the real payment endpoint; the original end/reload/undo journey remains covered.
The API was restarted after fixture cleanup; the CRM root and changed transformed page returned
HTTP 200 and the unsigned API correctly returned 401. A later signed-out screenshot attempt
timed out during capture; the signed-in tester screenshots remain the visual evidence.

## Post-publication owner checks

After the owner publishes and separately authorizes the review, inspect the integrity list for
the named Twin Shores outside-window payments, Hunters Glen and the five worked-but-lost
seasons, and the College Hills gap. Record discrepancies read-only. Corrections are separate,
explicit UI actions by the owner; this implementation does not run them automatically.
