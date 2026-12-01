---
name: Contract non-renewal boundaries
description: Business intent behind seasonal non-renewal and the limited customer-inactivation job exception.
---

Non-renewal records a decision about future business, not cancellation of the season still being delivered. It belongs to the final renewal-source season, independently of the season displayed as current and the multi-year set's lifecycle owner.

**Why:** The owner explicitly rejected both marking worked seasons lost and creating placeholder seasons solely to record a renewal outcome.

**How to apply:** Preserve worked-season scope, billing, operating status and independent editability. Keep decision targeting separate from display navigation.

Customer inactivation after a marked season ends is a narrow, explicitly authorized exception to the older prohibition on Contract Center background jobs. Active/Lost display and renewal eligibility remain read-time projections. A season includes its entire Colorado end date; processing begins the following day. Undo never automatically reactivates a customer.

**Why:** The owner requested automatic inactivation only when no other business remains open, with an explicit opt-out, and required already-inactive customers to remain inactive after undo.

**How to apply:** Do not generalize this exception into operating-status sweeps. Eligibility must include other agreement lines and both future/in-effect signed business and draft/sent business.

Inactivation must serialize with creation of new business as well as updates to existing seasons.

**Why:** Locking only the currently visible seasons cannot prevent a concurrent new agreement or season from invalidating the “no other open business” decision. The conservative shared company gate intentionally protects absent rows too.

**How to apply:** Retain the coordinated writer/sweep lock protocol unless replacing it with an equally phantom-safe protocol; preserve RFP-before-agreement locking.

Early ending refuses while a later draft/sent season remains unresolved in the same agreement. Resolve that pending work through its existing status operation before retrying; early ending must not strand it or acquire RFP locks after taking the company gate.

**Why:** A pending renewal can otherwise still sign and can indefinitely prevent explicitly requested customer inactivation. Silently closing it would also bypass its RFP lifecycle.

**How to apply:** Preserve the explicit refusal or reuse the full established pending-renewal lifecycle with the correct lock order; never set only non-renewal fields around open successor work.

Active customers is a transition-month responsibility review, not a replacement for the manually maintained customer status or the operational parent-coverage policy.

**Why:** The owner wants to look backward and ahead at contract starts/endings while deciding explicitly whether to change a customer's status. A historical or future report date must not silently synchronize today's stored status.

**How to apply:** Keep responsibility derived on read and status corrections deliberate. Do not expand this report into dashboard synchronization or change operational coverage inheritance without separate approval.

Contract attention uses unsigned work before new-draft classification when a
pending season covers today and no signed season does. Before the pending period
starts, a never-signed agreement remains a new draft. Explicit decisions on the
final renewal source take precedence over unsigned work.

**Why:** The owner explicitly corrected the attachment's conflicting first-match
ordering to preserve the College Hills example, while retaining final-source
non-renewal decisions and the Aspen pre-service distinction.

**How to apply:** Treat that clarification as authoritative when changing
classification, rather than restoring the attachment table's original order.
