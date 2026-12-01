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
for safe fixture design. Mailbox-unavailable failures have also reproduced on
unchanged source with the local API stopped, so a stopped local workflow does
not prove that a shared database's connected fixtures are isolated. Preserve
that baseline evidence rather than relaxing production sender authorization.

Persistent browser fixtures must use a complete valid seeded ticket workflow,
not the reduced workflow used by a narrowly scoped service test.

**Why:** API startup validates seeded workflows across every company in the
shared development database. An incomplete disposable Task workflow can prevent
the whole API from starting, even though the intended invoice test never uses
the missing scheduling steps.

**How to apply:** Create the full canonical workflow before restarting the API,
and remove reduced service-test fixtures before beginning browser verification.
