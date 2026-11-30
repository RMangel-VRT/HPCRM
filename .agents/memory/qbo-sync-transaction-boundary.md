---
name: QuickBooks sync transaction boundary
description: Preserve independently committed OAuth rotation when customer reconciliation rolls back.
---

Keep OAuth refresh-token rotation outside customer mirror/reconciliation
transactions. Explicitly join only the local data writes to that transaction;
remote pull acquisition must not inherit a customer-write transaction.

**Why:** QuickBooks rotates credentials remotely. Rolling back newly stored
credentials after a later pagination/normalization/reconciliation failure can
leave the company holding an invalid old refresh token.

**How to apply:** When adding sync entry points, reuse the customer lock and its
explicit transaction for mirrors/reviews/customer metadata, but do not bind all
ambient database calls (including `qboRequest`'s credential refresh) to it.

Invoice creates require a committed recovery claim **before** the transaction
that makes the external write. A claim inside that transaction is insufficient.
Keep uncertain creates lookup-only; an empty lookup after a timeout does not
prove the external system never received the write.

**Why:** A remote invoice survives a local database rollback or a lost response.
Erasing the claim with the rollback makes a retry indistinguishable from a new
create and can charge the customer twice.

**How to apply:** Preserve frozen reviewed request facts and remote-company
identity across recovery; block intervening draft edits and cancellation while
the outcome is uncertain. Never weaken this to an in-memory retry guard or an
attempt row committed only after the remote response.

A failed recovery read never proves that an earlier invoice create failed.
Preserve lookup-only uncertainty even for a definitive HTTP rejection of the
read. Only a definitive rejection of the actual create write can release it.

**Why:** Resetting uncertainty on a failed GET can unlock edits/cancellation
while an issued external invoice still exists.

**How to apply:** Keep failure classification tied to the specific operation,
not just the HTTP status of the most recent request.

Destructive invoice actions must inherit the issuing company's identity, not
merely pin whichever QuickBooks connection happens to be current.

**Why:** QuickBooks invoice IDs are realm-local; reconnecting can give the same
stored ID a different meaning.

**How to apply:** Require successful issuance provenance and compare its realm
and environment before any void read or write. Missing provenance fails closed.

QuickBooks' 50-character request-ID limit applies to the URL-encoded value, not
just the raw key. Durable local claim keys and wire request IDs serve different
purposes; shortening the latter must remain deterministic across recovery.

**Why:** The owner supplied a live validation fault where colon escaping expanded
an otherwise short invoice key beyond QuickBooks' limit. The owner confirmed
all prior production creates had been definitively rejected, authorizing the
initial wire-ID switch without a legacy compatibility branch.

**How to apply:** Measure encoded IDs in transport assertions. Future changes
to the wire-ID scheme must assess already accepted and uncertain operations;
the original no-compatibility authorization is not permission to change IDs
again after successful issuance.
