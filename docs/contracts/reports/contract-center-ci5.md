# Contract Center · Slice CI5 verification report

**Date:** December 8, 2026
**Scope:** Remove a contract document (`DELETE /api/contract-center/documents/:documentId`, `SeasonDocuments.tsx` Remove action + confirm dialog, EN/ES translations, real-DB and rendered tests).
**Migration:** None.
**Published / production writes:** None. Nothing was published and no production data was changed.

## Changed files

- `artifacts/api-server/src/lib/contractSeasonLifecycle.ts` — added `removeContractDocumentRow` (under `lockTerm`, deletes `term_documents` row and writes `Removed document <filename> (<kind>, v<version>): <reason>` history without altering status, activation, or other versions) and `cleanupRemovedDocumentObject` (post-commit shared-object check across `term_documents` and `customer_documents`, `deletePrivatePath` with `ignoreNotFound`, logs and swallows storage errors).
- `artifacts/api-server/src/routes/contractCenterLifecycle.ts` — added `DELETE /api/contract-center/documents/:documentId` (admin and office, active-company `X-Company-Id` guard matching CI4, reuses `seasonReasonSchema`).
- `artifacts/api-server/src/lib/contractDocumentRemove.integration.test.ts` — real-DB integration tests covering all §C requirements including the end-to-end Delete season unblock flow.
- `artifacts/highplains-crm/src/components/contracts/SeasonDocuments.tsx` — added admin/office **Remove** button after View and Download on owned season rows, confirm dialog with required copy and reason field, verbatim server error display, and post-delete refresh.
- `artifacts/highplains-crm/src/pages/ContractPage.tsx` — passed `canRemove`, `companyId`, and `onRemoved` (invalidating agreement detail, integrity list, customer contract summary, attention, list, and revenue) to `SeasonDocuments`.
- `artifacts/highplains-crm/src/components/contracts/SeasonDocuments.rendered.test.tsx` — added rendered tests for Remove visibility, covered-row exclusion, dialog copy, reason validation, verbatim server error, `X-Company-Id` header, and refresh callback.
- `artifacts/highplains-crm/src/i18n/locales/en.ts`, `artifacts/highplains-crm/src/i18n/locales/es.ts` — added EN/ES strings under `contractDocuments`.

## Test counts against baseline

| Suite | Baseline | After CI5 | Delta |
| --- | --- | --- | --- |
| `contractDocumentRemove.integration.test.ts` (real DB, `CONTRACT_INTEGRITY_DB_TEST=1`) | — | 6 / 6 passed | +6 |
| `contractSeasonLifecycle.integration.test.ts` (CI4, real DB, `CONTRACT_INTEGRITY_DB_TEST=1`) | 6 / 6 passed | 6 / 6 passed | 0 |
| `contractCenterLifecycle.test.ts`, `contractCenterService.test.ts`, `contractCenterBoard.test.ts`, `contractCenterRenewals.test.ts`, `customerDocuments.test.ts`, `customerDocuments.integration.test.ts` | 187 / 187 passed | 187 / 187 passed | 0 |
| `SeasonDocuments.rendered.test.tsx` + `SeasonLifecycle.rendered.test.tsx` | 10 / 10 passed | 12 / 12 passed | +2 |

Note: `artifacts/api-server/src/routes/contractCenter.test.ts` had 37 pre-existing failures on `main` at baseline (its test helper sets `activeRole` without `accessRole`); CI5 did not modify that file.

## Typecheck delta

- `pnpm run typecheck:libs`: 0 errors (baseline: 0).
- `artifacts/api-server`: 576 pre-existing errors (baseline: 576; delta: 0; 0 errors in changed/added files).
- `artifacts/highplains-crm`: 186 pre-existing errors (baseline: 186; delta: 0; only the pre-existing `variant="link"` error on `SeasonDocuments.tsx` line 47 remains).
- `artifacts/highplains-mobile`, `artifacts/mockup-sandbox`, `scripts`: 0 errors (baseline: 0).

## UI verification note

Signed-in browser UI was not visually captured by screenshot; all Remove dialog, role gating, error handling, and refresh behaviors were verified via jsdom rendered tests (`SeasonDocuments.rendered.test.tsx`), and both `artifacts/api-server` and `artifacts/highplains-crm` workflows restarted cleanly.
