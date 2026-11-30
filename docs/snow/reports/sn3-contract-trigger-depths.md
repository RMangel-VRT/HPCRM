# SN3 — Contract snow trigger depths

## Scope and ownership

Implemented against merged SN2 predecessor `0c326ba3`, confirmed equal to fetched
`origin/main` before implementation. Read the shared rules, slice and clickable
HTML property drawer directly. Existing CRM components and translations are used;
no mockup records, design system, mobile UI, coverage fallback or later Snow-plan
behavior was added.

The governing agreement term owns nullable numeric walks/drives interpretations.
Wording remains authoritative. Zero means any accumulation; blank means null.
Depths accept 0–48, with database storage `numeric(4,1)`. Renewals carry all three
fields; legacy Copy clears all three. Missing depths do not create question flags,
and `contractQuestionFlags.ts` was not changed.

Our-form creation drafts track manual wording edits and automatic generation
separately, including across session-storage reloads. Numeric edits cannot rewrite
manually edited wording, arbitrary restored wording, blank older wording, or their
form. Existing term edits never regenerate contract wording.

## Migration and API

- **Migration:** `0109_contract_snow_trigger_depths.sql`, the next unused number
  after the merged `0108` migration. Both columns and named bounds checks are
  additive and guarded. No defaults, inferred depths or customer backfill.
- Applied twice to **Development only** to verify idempotence.
- Both schema declarations and the ownership map were updated.
- **New endpoints: none.** Existing create, term PATCH, detail, renewal,
  customer-summary and export endpoints carry the fields.
- PATCH still keeps only supplied keys. Omitted depths do not reset saved values;
  `""` explicitly clears a depth to null.
- Existing authorization, company scoping, private file access, standing crews,
  teams, ticket generation, locking, deletion and billing rules are unchanged.
- CSV import headers and numeric parsing were extended alongside export, including
  CSV renewal inheritance, so exporting/reimporting cannot lose the new values.

## Verification

Logs are retained under ignored `generated-artifacts/sn3/`.

| Check | Result |
|---|---|
| API Vitest: snow depths, changing renewals, Copy, customer summaries, CSV renewals/audits, lifecycle endpoints | **350 passed**, 7 files |
| CRM Vitest: snow depth logic/components, save/create helpers, New Contract rendered flow | **60 passed**, 5 files |
| Existing `ContractWidgets.rendered.test.tsx` | **22 passed, 8 failed**; the identical 8 failures reproduce on an isolated unchanged predecessor archive |
| Root `pnpm run typecheck` | **585 errors before → 585 after**, no added file/error-code diagnostics; existing API failures keep the root command failing |
| Separate CRM typecheck | **183 before → 183 after**, no added file/error-code diagnostics |
| Required extensions | Passed |
| Schema drift, required SQL objects and declaration parity | Passed |
| PostgreSQL actual bounds | Temporary table copied real term checks; 0, 48 and NULL accepted; −1 and 49 rejected for each column; rolled back, no customer records touched |
| Migration replay | Passed |
| Whitespace/diff check | Passed |
| Signed-in browser journey | Passed using a synthetic company/admin/customer; created through the full wizard, edited/saved/reloaded 0 and 48, then cleared walks to NULL; custom wording preserved |

The pre-existing contract-panel failures involve stale test request expectations
that count unrelated GET requests and existing rate-editor assertions. They were
not hidden or weakened. The unchanged-source archive was removed after baseline
comparison to prevent duplicate configuration discovery.

The browser journey confirmed the exact Two/Four default wording, preservation
after manual edits, visible numeric labels and reload persistence. No question
was added when a numeric depth was cleared. All fixture-owned database records
were removed with exact-ID/company/slug guards and post-cleanup counts were zero.
Screenshots: `vbek3y` (numeric creation fields and generated wording), `8san71`
(custom wording protected), `apt58s` (created contract), `mfjhmu` / `srdm9j`
(saved/reloaded clear). A separate screenshot capture timed out; the signed-in
browser screenshots were inspected instead.

The browser also observed a disabled Contracted Services PDF action with
“Unable to open the PDF. Please try again.” and a 404 on the synthetic draft.
This separate document action was not changed or investigated in this slice.

New tests cover both validators, zero/blank/bounds, omitted PATCH fields, renewal
years, copy clearing, adjacent export columns, CSV import/renewal carry-over,
summary projection, unchanged wording-only flags, manually edited/default/their-form
wording rules, and saved-draft persistence.

## Files changed

### Database and ownership
- `.migration-backup/migrations/0109_contract_snow_trigger_depths.sql`
- `lib/db/src/schema/schema.ts`
- `artifacts/highplains-crm/src/shared/schema.ts`
- `docs/ownership/data-ownership-map.md`

### API (`artifacts/api-server/src/`)
- `lib/contractCenterService.ts`
- `lib/contractChangingRenewal.ts`
- `lib/contractCenterCopy.ts`
- `lib/customerContractSummary.ts`
- `lib/contractAuditFiles.ts`
- `lib/contractAuditExport.ts`
- `lib/contractAuditPlan.ts`
- `lib/contractRenewalPlan.ts`
- `lib/snowTriggerDepths.test.ts`
- `routes/contractCenterLifecycle.test.ts`

### CRM (`artifacts/highplains-crm/src/`)
- `components/contracts/contractTypes.ts`
- `components/contracts/contractSave.ts`
- `components/contracts/newContractDraft.ts`
- `components/contracts/snowTriggerDepths.ts`
- `components/contracts/SnowTriggerDepths.tsx`
- `components/contracts/ContractWidgets.tsx`
- `components/contracts/CustomerContracts.tsx`
- `components/contracts/snowTriggerDepths.test.ts`
- `components/contracts/SnowTriggerDepths.rendered.test.tsx`
- `components/customer/CustomerContractPanels.tsx`
- `components/customer/pages/SnowPage.tsx`
- `hooks/useCustomerContractSummary.ts`
- `pages/NewContractPage.tsx`
- `pages/NewContractPage.rendered.test.tsx`
- `pages/ContractPage.tsx`
- `i18n/locales/en.ts`
- `i18n/locales/es.ts`

### Handoff
- This report.
- `.agents/memory/snow-handler-direction.md`: durable wording-generation boundary.

`ScopeEditor.tsx` and its `hideSnowTriggers` behavior remain unchanged.
No publication or production write was performed.
