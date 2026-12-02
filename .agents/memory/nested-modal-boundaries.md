---
name: Nested modal boundaries
description: Full-screen overlays opened from a modal drawer must participate in its modal stack.
---

Use the existing Radix Dialog primitives for an interactive full-screen overlay
opened from a Radix Sheet, rather than a plain body portal with `role="dialog"`.
Explicitly restore focus to the opener when the overlay has no DialogTrigger.

**Why:** A plain snow-map portal was outside the Sheet's focus trap and
pointer-event boundary. Replacing it with a managed Dialog fixed the boundary,
but opener focus still needed explicit restoration without a DialogTrigger.

**How to apply:** For nested viewers, preserve underlying drawer state and test
both Close and Escape with focus returning to the original control. A portal's
z-index and ARIA role alone do not establish a modal boundary.
