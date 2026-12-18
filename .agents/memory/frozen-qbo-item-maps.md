---
name: Frozen QuickBooks item maps
description: Rules for per-invoice QuickBooks item maps, the admin freeze and the rebind guard (Revenue Categories rule 8).
---

Issued invoices post updates (revisions, drift repair) to the items they first posted to; current
bindings only for keys new to the invoice. Item links cannot change while any issued invoice lacks
a map; the admin freeze fills them. Never run the freeze automatically.

**Why:** the Dec 31 rebind to new-year items would otherwise move prior-year revenue on revisions.

**How to apply:**
- Guard compares the *effective* item (plants follows landscape materials when unbound), so giving
  plants its own item is a change. First-time and same-item links are always allowed.
- Scope is status `issued` with a QuickBooks id; void/superseded never block or get frozen.
- Freeze never writes partial maps: invoices with an unbound key stay unfrozen and are reported.
- Freeze shares the company QuickBooks-items advisory lock with link changes; do not add visit or
  invoice locks to it (lock-order cycles).
- Claims made before the map existed have no snapshot map; leave those invoices for the freeze.
