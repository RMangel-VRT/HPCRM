---
name: Signed-in screenshots without seeding
description: How to capture screenshots of admin/office-only CRM pages when no usable dev sign-in or data exists.
---

The development database's known sign-in (Randy) is a crew supervisor, and dev has little project/estimate data, so admin/office pages cannot be shown live without seeding or changing roles — both of which need user approval.

Capture them instead from the real running CRM dev server with puppeteer-core (in the pnpm store) and Nix Chromium, intercepting `/api/*`: answer `/api/auth/me` with an admin user, answer the page's endpoints with a fixture, refuse writes, and answer everything else empty. State this method in the report.

**Why:** The Screenshot tool cannot sign in, and the testing subagent would still face missing roles/data; this keeps the real app shell, CSS and components while touching no data.

**How to apply:** Keep the harness script in ignored `generated-artifacts/`, store the images under the report's tracked `assets/` folder.

If every page (even `/login`) ends in "Page crashed!" under the Nix-store Chromium, the browser build is at fault, not the app: launch `/repl/tools/bin/chromium` instead.

The app shell's sidebar crashes the whole page (error boundary) if `/api/scheduling/queue` is answered with the generic empty `[]`; answer it with `{ needsScheduling: [], slipped: [] }`. Other unknown endpoints tolerate `[]`.
**Why:** the badge reads `.needsScheduling.length` without a guard.

On the ticket page, also answer `/api/estimates/by-ticket/:id` (and `/api/tickets/:id/work`) with `null`, not `[]`: the estimate panel reads `.versions.find` and the `[]` answer trips the app error boundary.
**How to apply:** when a fixture page shows "Something went wrong", log console-error argument stacks from puppeteer to find the component, then give that endpoint its real empty shape.

On the customer page, answer `/api/customers/:id/quickbooks-card` with its real shape including a `customer` object (`{ qboSyncState, qboCustomerId }`) and `billsThroughParent`; a bare `{ reviews: [] }` crashes the page through the card-state helper. Answer `/api/invoices/feature` with `{ enabled: true }` when the page needs Invoice Center.

Dev-server Vite overlay "(unknown runtime error)" during puppeteer runs is usually Chromium's benign "ResizeObserver loop completed…" notice when a Radix Select opens; remove `vite-error-overlay` before clicks/screenshots or it swallows the next click.
**How to apply:** record window `error` events in a plain-string `evaluateOnNewDocument` script — a TS function body passed through tsx can break in the page and silently skip later listeners.

For flows that must show real server reads after a write (e.g. Snow Plan after a layer upload), forward the page's API calls to a small harness that mounts the real route modules on the development database as an existing fixture-company admin (the Synthetic SB2 company has an admin, a dated snow season and snow-contract properties). Undo any rows created, through the UI, before finishing.
**Why:** intercepted fixtures cannot prove a server-computed state change; the fixture admin avoids changing real users' roles.
