# Invoice Center IC14 — URL-safe QuickBooks request IDs

## Scope and acceptance

The owner approved the bounded request-ID fix and regression tests, with no new
type errors. Unrelated pre-existing typecheck repairs, publishing and a live
PR-1001 retry are excluded. The original brief's production-success condition
remains a separate owner-authorized post-publish check, not a claim made here.

## Implementation

- `artifacts/api-server/src/services/invoiceQbo.ts`: exported `qboRequestId`
  hashes the complete local key using SHA-256, takes the first 40 lowercase hex
  characters, and appends `-{retry}` only when a retry argument is provided.
  Create and void use the hash alone; updates use the persisted retry suffix.
  All three write URLs retain `encodeURIComponent`. The legacy update-only
  short-key/base64url branch is removed.
- `artifacts/api-server/src/services/invoiceQboBody.test.ts`: a known SHA-256
  vector verifies the exact algorithm, including hashing short inputs; three
  parameterized cases exercise create/void/update keys with every retry from
  0 through 999, stability, allowed characters and encoded lengths.
- `artifacts/api-server/src/services/invoiceQbo.integration.test.ts`: all
  captured create/void POSTs must have URL-safe IDs whose encoded length is at
  most 50. Successful create and stale-token void retry assertions also check
  the exact hash against the unchanged persisted full key.
- `artifacts/api-server/src/services/invoicePayments.integration.test.ts`:
  encoded-length and allowed-character assertions cover captured update/void
  requests, including failure and recovery paths.
- `artifacts/api-server/src/services/invoiceRevisions.integration.test.ts`:
  update mocks and captured POSTs check encoded length; stale-token retries
  check the new hexadecimal hash and distinct `-0`/`-1` suffixes. Existing
  timeout/rollback replay tests still require the identical request URL.
- `.agents/memory/qbo-sync-transaction-boundary.md`: recorded the provider's
  encoded-length rule and the limited authorization for changing the initial
  wire-ID scheme; future switches must account for accepted/uncertain writes.

No database keys, claim persistence, transaction boundaries, recovery policy,
payloads, financial values, error codes or IC13 diagnostics were changed.
No schema change or migration is necessary. No frontend behavior changed, so
invoice UI screenshots or browser-interaction tests are not relevant to this
wire-format correction; verification uses transport assertions and real
Development PostgreSQL fixtures with mocked QuickBooks.

## Verification

- Focused suite: **4 files, 85 tests passed** (196.83 seconds), covering invoice
  body/request-ID helpers, create/void lifecycle, payment/update lifecycle and
  revisions. The helper tests add four cases, including 3,000 retry combinations.
  Existing lost-response, rollback, concurrent-write and stale-token recovery
  tests remain green.
- Root `pnpm run typecheck`: baseline and final both exit 2 with **576 existing
  TypeScript diagnostics**. Diagnostic lists are identical after normalizing
  source line/column offsets. No new diagnostics; unrelated repairs remain
  excluded as approved.
- Baseline was captured before edits in the same checkout; final used the same
  root command after the complete code/test change. Full logs are retained in
  the ignored `generated-artifacts/ic14-*.log` files.
- Integration checks use real Development PostgreSQL and disposable company
  fixtures, with the development API stopped so background OAuth workers cannot
  alter fake-token fixture connections.
- API workflow rebuilt and restarted successfully after the tests; proxied
  `/api/healthz` returned `{"status":"ok"}`. Build-time PDF runtime verification
  also passed. `git diff --check` passed.
- A general landing-page screenshot attempt timed out during image capture.
  No frontend changes were made; the healthy API and captured wire-format
  assertions are the relevant verification, not an authenticated UI screenshot.

## Production follow-through

Nothing was published; no production writes, real QuickBooks writes or live
PR-1001 retry were performed. After the owner publishes and separately
authorizes a retry, verify that PR-1001 is created exactly once in QuickBooks
and reconciles locally. If QuickBooks rejects another field, IC13 retains that
separate reason; this task cannot guarantee acceptance of the rest of the live
invoice body without that authorized check.
