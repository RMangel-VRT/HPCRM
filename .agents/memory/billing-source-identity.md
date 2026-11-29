---
name: Billing source identity
description: Invoice claims must survive ordinary saves of their owning payment schedules.
---

Treat an unchanged contractual payment as the same billable obligation across
owner saves. A future-only schedule change must not make the current month's
already claimed payment eligible for invoicing again.

**Why:** A unique index on copied source IDs cannot prevent duplicate charges if
the owning editor deletes and recreates those IDs during an ordinary save.
Concurrency tests against unchanged IDs miss this failure.

**How to apply:** Inspect the source owner's replacement and date-expansion
paths when adding billing feeders. Verify through the actual owner endpoint,
including unchanged saves, future-only edits and already-issued invoices.
Preserve invoice snapshots. Changes/removals of a live claimed obligation need
an explicit conflict or correction workflow, never a silently new claim.

Include destructive imports of upstream agreement records in that audit, not
only payment editors. Cascading child deletion can destroy payment identities
while generic invoice provenance survives, bypassing payment-editor protection.
