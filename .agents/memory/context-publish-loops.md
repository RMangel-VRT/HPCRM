---
name: Context publish loops
description: Why page-level publishers (breadcrumbs etc.) must not subscribe to what they publish, and how a render loop crashed every ticket page.
---

A page that publishes into shared context from an effect must not also re-render on that context's value, and its effect dependencies must be stable or content-keyed.

**Why:** A Dec 2026 release made TicketDetail's breadcrumbs depend on a helper that returned a fresh object every call. The breadcrumb hook also subscribed the page to the items, so publish → provider update → page re-render → new object → publish looped. Production showed React #185 on every ticket page. The minified stack pointed at Radix compose-refs in the breadcrumb bar's `.map`, which is where React gave up, not where the loop started. The setter and items now live in separate contexts, and publishing is keyed on crumb content.

**How to apply:** Memoize object-returning helpers (for example the Project Center origin meta) before using them as hook dependencies. When React #185 names a Radix ref or slot, check the effects that set context or parent state first. Rendered tests can hang indefinitely on such loops under act(). A render-count guard that throws makes them fail fast.
