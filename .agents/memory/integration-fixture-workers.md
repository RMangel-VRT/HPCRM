---
name: Integration fixtures and background workers
description: Running development workers can change disposable integration-fixture capabilities mid-test.
---

Run real-database tests that seed connected mailboxes or QuickBooks connections
with fake tokens while the development API workflow is stopped. Start the API
again for browser verification after those suites finish.

**Why:** Startup and periodic workers discover all connected development rows,
including disposable fixtures. A failed token refresh can change a fixture's
connection status while a test expects it to remain send-capable, producing
unrelated authorization failures and inconsistent baseline counts.

**How to apply:** Do not alter existing companies or disable their settings to
stabilize tests. Isolate the test runner from the API workers, retain original
baseline failures, and distinguish concurrency-only DDL deadlocks from functional
failures with a narrowly scoped repeat.

For transport tests that do not test mailbox visibility itself, prefer a
credential-free, sync-disabled fixture mailbox and an injected sender capability.

**Why:** Fake connected OAuth rows are discoverable by workers and can lose their
send capability mid-test. Keeping them ineligible for real sync also prevents
accidental provider traffic; stopping a local workflow alone is not a substitute
for safe fixture design.
