# Hotfix: ticket detail infinite render

Date: 2026-12-21. Governing brief:
`attached_assets/Pasted--Replit-Prompt-HOTFIX-Every-Ticket-Detail-Page-Crashes-_1797897191193.txt`.
Nothing was published. No migration and no schema change.

## Symptom

After the Dec 21 publish, every `/dashboard/tickets/:id` page (and the Project Center
`/dashboard/projects/requests/:id` and `/dashboard/projects/jobs/:id` routes, which render
the same `TicketDetail` page) hit the error boundary with React #185, "Maximum update depth
exceeded". The production stack ended in Radix compose-refs under `Array.map`; that was the
breadcrumb bar (`AppBreadcrumb` → `BreadcrumbLink asChild` per crumb) re-rendering when React
gave up, not the source of the loop.

## Cause

The Project Center finish replaced TicketDetail's breadcrumb call with a `useMemo` whose
dependencies included `pcOriginMeta`. `projectCenterOriginMeta()` returns a new object on every
call, so the memo, and the `useSetBreadcrumbs(breadcrumbs, [breadcrumbs])` effect, ran on every
render. `useSetBreadcrumbs` read the single breadcrumb context, which made TicketDetail a
subscriber to the breadcrumb items. The loop:

1. TicketDetail renders and gets a new `pcOriginMeta` and a new `breadcrumbs` array.
2. The effect publishes the breadcrumbs, and the provider's context value changes.
3. TicketDetail re-renders as a context consumer, and the cycle repeats from step 1.

This happens with or without a `?return=` URL, because the fallback origin object is also
new on every call. That is why every ticket type broke.

## Fix

- `pages/TicketDetail.tsx`: `pcOriginMeta` is memoized on the return URL, and the breadcrumb
  memo depends on the primitive `href` and `labelKey` instead of the object.
- `hooks/use-breadcrumbs.tsx`: the items and the setter now live in separate contexts. Pages
  that only publish breadcrumbs no longer re-render when breadcrumbs change, and
  `useSetBreadcrumbs` re-publishes only when the crumbs' labels or hrefs change. The existing
  `deps` argument is still accepted so every call site keeps working. `useBreadcrumbs()` still
  returns `{ items, setItems }`.

## Other places checked

- **Project Center detail routes:** these are the same `TicketDetail` component, so the same
  fix covers them and the regression test exercises them.
- **Estimate builder header:** `pcOriginMeta` is used only in render output, not in hook
  dependencies, and the builder does not publish breadcrumbs. No loop.
- **Customer Legacy proposals modal:** its effects depend on primitive `url` and `companyId`
  values, and the `asChild` buttons have no state-setting refs. No loop.
- **Other `useSetBreadcrumbs` callers:** all pass primitive dependencies, and the
  content-keyed hook now makes unstable arrays harmless as well.

## Verification

- New `pages/TicketDetail.renderLoop.rendered.test.tsx` mounts the real `AppBreadcrumb`, a
  render-count guard and `TicketDetail`. It covers an estimate request, a Project and a Task,
  each opened from the Tickets list and from a Project Center step with a `return` URL. It
  asserts that there is no error boundary, no "Maximum update depth" error and that the
  breadcrumb render count stays stable. For the Project Center cases it also checks the
  breadcrumbs (Project Center › step › ticket) and that the "← {Step}" back button returns to
  the step URL. A separate case checks the guardrails: Estimate sent and Decision Received are
  locked, Closed – Lost is not, and the Legacy request badge shows.
  - Before the fix: all 7 cases failed ("breadcrumbs re-rendered more than 60 times").
    `TicketDetail.tj1.rendered.test.tsx` hung indefinitely for the same reason.
  - After the fix: all 7 pass.
- Related suites: 24 files and 430 tests ran, covering TicketDetail (tj1, visits), Project
  Center page and flow, Legacy Flow Guardrails, Tickets list Project Center, the Proposal
  draft 409, customer pages, routes, the estimates rail and others. 429 passed. The one failure,
  in `CustomerDetail.cp3.rendered.test.tsx` ("services KPI … overdue drives attention"), fails
  identically on an isolated archive of the pre-fix commit. It is a server-rendered test
  unrelated to breadcrumbs.
- Typecheck: the changed files add no new diagnostics. The existing `TicketDetail.tsx`
  `(doc, index)` implicit-any is pre-existing. The workspace has many pre-existing errors
  elsewhere in api-server and highplains-crm.
- The dev server transforms both changed modules successfully.
- Publish: no database or schema files changed, so there is nothing for Publish to DROP or
  TRUNCATE.

## After publishing

Open any ticket. Then open a ticket from Project Center → Requests and press the back button.
It should return to Requests.
