# Invoice Center IC13 — show why QuickBooks rejected an invoice

## Why

Production push of **PR-1001** failed on 2026-11-30 at 20:56:49 UTC. The only
evidence was `QBO_REQUEST_FAILED`, the generic sentence and HTTP 502: the
QuickBooks fault body and `intuit_tid` were discarded. IC13 keeps that evidence
as a bounded, plain-text diagnostic in the server log and in the existing push
error banner. It does **not** diagnose or retry PR-1001.

## Implemented behavior

- **Shared summarizer** (`artifacts/api-server/src/services/qboDiagnostics.ts`,
  re-exported from `qboClient.ts`). Format:
  `QuickBooks {step} failed ({status}, tid {intuit_tid}): {code} {Message} — {Detail} (field {element})`,
  multiple errors joined by `; `. Reads both `Fault.Error` and lowercase
  `fault.error`. Missing header → `tid not provided`. Non-JSON →
  `reply was not valid JSON`. Parsed reply without the expected invoice →
  `reply did not contain the expected invoice data`. No reply → `timeout`,
  `network error` or `no reply` wording. Control characters are flattened to
  spaces, each field is capped at 300 characters and the whole summary at
  1,000 characters.
- **Invoice push/update/void** (`invoiceQbo.ts`). Each QuickBooks call is tagged
  with its step (`lookup`, `create`, `update`, `void`, `read`). On failure the
  diagnostic is logged as `QuickBooks request failed` with `companyId`,
  `invoiceId`, `operation`, step, kind, status, tid, faults and summary — never
  request bodies, tokens or headers. The thrown error object, its code, HTTP
  status and the definitive-rejection flag are unchanged; the diagnostic travels
  beside the error in a `WeakMap`.
- **Persisted message.** `invoice_qbo_pushes.error_message` now stores the
  summary when one exists. For `QBO_OUTCOME_UNKNOWN` the existing
  "QuickBooks may have received this invoice…" warning stays first, followed by
  the summary, capped at 1,000 characters. Failures without a diagnostic keep the
  previous generic sentence. No column, migration or API shape changed.
- **Payment checks** (`invoicePayments.ts`, step `payment_check`) and **statement
  reads/PDFs** (`statementSources.ts`, steps `statement_read`, `statement_pdf`)
  log the same structured warning only. Their codes, thrown types (including the
  rethrown `SyntaxError` for invalid JSON) and statement `invoiceNumber`
  context are unchanged.
- **CRM banner** (`InvoiceQbo.tsx`). Under the existing translated heading and
  safe text, a `QuickBooks said:` / `QuickBooks respondió:` line shows the
  persisted reason as a React text node (`data-testid="text-push-error-detail"`).
  `pushErrorDetail()` strips the legacy generic sentences and the
  `QuickBooks operation failed` fallback, so older rows show no extra line. The
  HTTP error body of a failing request is still never displayed. No layout,
  permission or route changes.

## Unchanged boundaries

Error codes, classification (codes and status only, never wording), push flow,
idempotency keys, lookup-only recovery after an uncertain create, credential
rotation, payloads, money values and customer push (`qboLastError`) behavior are
untouched. A failed recovery lookup after a timed-out create still records
`QBO_OUTCOME_UNKNOWN` and sends no second POST (tested).

## Deviations from the plan

- The helper lives in a separate pure module `qboDiagnostics.ts` instead of
  inside `qboClient.ts`, so unit tests need no database mocks; `qboClient.ts`
  re-exports it for callers.
- Errors raised by `invoiceQboMirrors` (local validation of an otherwise valid
  reply) carry no QuickBooks diagnostic; they keep the generic message.
- The brief mentioned a QuickBooks invoice PDF step. Merged code has no such
  call for invoices; the only QuickBooks PDF fetch is the statement
  `fetchExternalPdf`, covered as `statement_pdf`.
- QuickBooks 200 replies carrying only a lowercase `fault` were previously
  treated as success by the invoice classifier; that classification was left
  unchanged on purpose (the summary reader recognizes the shape when it is a
  failure).

## Verification

| Suite | Result |
| --- | --- |
| `qboDiagnostics.test.ts` | 7/7 |
| `invoiceQbo.integration.test.ts` (real Development DB, disposable companies) | 21/21 |
| `statements.integration.test.ts` + `invoicePayments.integration.test.ts` | 63/63 |
| `invoiceRevisions.integration.test.ts` | 18/18 |
| `qboClient.test.ts`, `qboClient.accept.test.ts`, `routes/invoices.test.ts`, `statementBranches.test.ts` | 171/171 |
| CRM `InvoiceCenter.rendered.test.tsx` | 54/54 |

New cases cover: rejected create with fault code/Message/Detail and tid;
rejected lookup with the lowercase fault shape; invalid JSON; empty reply;
timeout followed by a failed recovery lookup (warning first, cap respected,
single POST); payment-check 500 fault, timeout and invalid JSON; statement read
503, statement PDF non-PDF/400 fault/timeout; banner shows HTML-like wording as
literal text; legacy messages show no detail line.

### Types and schema

- Root `pnpm run typecheck`: fails on pre-existing diagnostics only.
- API: **576 baseline / 576 final**. Baseline from an isolated `git archive HEAD`
  (with sibling CRM source and built library declarations) outside the
  workspace; normalized diffs differ only in absolute archive paths. No
  diagnostics in touched files.
- CRM: **183 baseline / 183 final**, no normalized differences.
- `schema-drift` validation: passes (schema in sync, required SQL objects
  present, declaration parity matches Development). One earlier run during a
  workflow restart reported 49 Snow-only differences; a rerun of both the
  command and the workflow passed with no change to schema files.

Logs are retained in `generated-artifacts/ic13-*.log` (ignored).

## Not performed

No publication, no production database read or write, no QuickBooks request
against any real company and no retry of PR-1001.

## Owner follow-through

After publishing, and only with a separately authorized retry of PR-1001, the
banner should show `QuickBooks said: QuickBooks create failed (…)` (or the
lookup step), and the deployment log should contain a `QuickBooks request
failed` warning with the same summary and `intuit_tid` for Intuit support.
