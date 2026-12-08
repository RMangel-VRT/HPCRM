# Contract Center · CC2-19 verification report

**Date:** December 8, 2026
**Scope:** Contracted Services PDF one contract year at a time (`contractYears`, windowed fulfillment, document model + `yearLine` + next-contract-year boundary note, HTML template, `GET /api/customers/:id/contracted-services.pdf?year=N`, `GET /api/customers/:id/contracted-services-targets` with `years` and `defaultYear`, OpenAPI codegen, and `ContractedServicesPdfButton` multi-year menu).
**Migration:** None.
**Published / production writes:** None.

## Changed files

- `artifacts/api-server/src/lib/customerServiceFulfillment.ts` — added optional 5th argument `window?: { start: string; end: string }` (used only with an explicit `termId`): filters demand rounds by `due` within `[window.start, window.end]`, scopes route activity and overdue checks to the window, and prorates shorter final-year route owed from `monthSpread` (or `null` without `no_count` when no spread exists).
- `artifacts/api-server/src/services/contractedServicesDocument.ts` — added `contractYears`, `defaultContractYear`, `ContractYearUnavailable`, and `yearLine`; updated `buildContractedServicesModel` to select a contract year, call windowed fulfillment, use the chosen year for `frequencyPhrase`/recurring fallback/boundary note/`dateLine`, clamp round-window display start to the contract year start without altering chemical promise dates or underlying rounds, and emit next-contract-year wording on earlier years while keeping single-year seasons unchanged.
- `artifacts/api-server/src/services/documents/contractedServices.ts` — prints `model.yearLine` under `model.agreement` when non-empty.
- `artifacts/api-server/src/routes/customerServices.ts` — added `year` query validation (`^[1-9]\d?$`, 400 `Select a contract year`, 404 `Contract year unavailable`) to `GET /api/customers/:id/contracted-services.pdf` and returned `years` + `defaultYear` from `GET /api/customers/:id/contracted-services-targets`.
- `lib/api-spec/openapi.yaml` + regenerated `lib/api-client-react/` and `lib/api-zod/` via `pnpm --filter @workspace/api-spec run codegen`.
- `artifacts/highplains-crm/src/components/contracts/ContractedServicesPdfButton.tsx` — extended target shape validation for `years`/`defaultYear`, kept single-year behavior unchanged (no `year` param), added contract-year menu (default marked first as `(current)`) for multi-year seasons and property-grouped year menu for multi-year parent customers.
- `artifacts/highplains-crm/src/i18n/locales/en.ts`, `artifacts/highplains-crm/src/i18n/locales/es.ts` — added `contractedServices.current`.
- Tests: `contractedServicesDocument.test.ts`, `contractedServices.test.ts`, `ContractedServicesPdfButton.test.tsx`, `ContractPresentation.rendered.test.tsx`.

## Verification

- `pnpm --filter @workspace/api-spec run codegen` (Orval + `pnpm -w run typecheck:libs`): passed with 0 errors.
- `contractedServicesDocument.test.ts`, `contractedServices.test.ts`, `customerServiceFulfillment.test.ts`, `contractedServices.render.test.ts` (real Chromium): 76 / 76 passed.
- `ContractedServicesPdfButton.test.tsx`, `ContractPresentation.rendered.test.tsx`: 16 / 16 passed.
- Typecheck: 0 errors in any changed or added files across `lib/`, `api-server`, and `highplains-crm`.
- Both `artifacts/api-server` and `artifacts/highplains-crm` workflows restarted cleanly.
