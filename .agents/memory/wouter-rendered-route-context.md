---
name: Wouter rendered route context
description: Router-only test fixtures do not populate useParams, which can mimic stale save/refetch failures.
---

When a rendered page uses Wouter `useParams`, mount it inside its matching
`Route`, not just a `Router` with a memory location. Assert the exact mutation
URL as well as its body.

**Why:** A router-only equipment fixture displayed query fixtures but supplied
an undefined record ID to saves. It looked like cache invalidation had failed
because the mock write was sent to the wrong URL.

**How to apply:** Before changing production cache behavior to fix a rendered
save/reload failure, check route context and captured request identity. Keep
mock query resolvers strict enough to reject undefined or unexpected IDs.
