# Branch invoices post to the parent's QuickBooks customer

## Behaviour
- `services/qboCustomerOwner.ts` is the one resolver (it uses `billsThroughParent`). It replaces
  `qboCustomerRefFor`. An unusable or other-company parent leaves the branch as its own owner.
- Readiness, list, detail and create use the owner. The CRM invoice stays on the branch.
- QuickBooks memo gains a first line `Branch: <name>`, inside the existing 1,000-character cap.
- `services/invoiceWorkLocation.ts` serves the create snapshot, revision snapshot and draft PDF.
- Parent statements include issued invoices of direct branches that bill through the parent.
  PR rows still arrive unticked. Branch codes are now `FB`, a digit, then a digit or A-F.

## Notes
- Built on SG2. SG3 had merged elsewhere but was not in this copy; check the memo composition in
  `invoiceQboBody.ts` still carries both additions after merge.
- A read-only production check of customer names/numbers and invoice line descriptions found no
  branch code of another length.
- A revision keeps the originally issued `CustomerRef`, while the branch memo line follows the
  customer's current billing setting.
- Statement lookups follow the current billing setting. If a parent later changes to `separate`,
  branch rows already on its statements show as missing.

## Verification (QuickBooks mocked, private disposable PostgreSQL)
- Invoice, statement and customer-sync API suites: 13 failures that also occur on the untouched
  base (document hash goldens, CP4 batch counts, a `.v2.pdf` key expectation and others).
- CRM invoice and statement screen suites: one `Statements.rendered` failure, also on the base.
- Invoice screen checked in English and Spanish with intercepted sample responses.
- No migration. No existing invoice was pushed, emailed, edited or cancelled.
