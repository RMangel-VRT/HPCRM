// @vitest-environment jsdom
// Regression: the Dec 21 release rebuilt TicketDetail's breadcrumbs from an origin
// object that was recreated on every render. The page also subscribed to the
// breadcrumb context, so publishing breadcrumbs re-rendered it, which published
// again — React #185 "Maximum update depth exceeded" on every ticket.
import { Component, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { TooltipProvider } from "@/components/ui/tooltip";

const toast = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: { id: "u1", activeCompanyId: "c1", activeRole: "admin", accessRole: "admin", isSuperAdminBool: false, activeTags: [] },
  }),
}));

import TicketDetail from "./TicketDetail";
import AppBreadcrumb from "@/components/AppBreadcrumb";
import i18n from "@/i18n";
import { BreadcrumbsProvider, useBreadcrumbs } from "@/hooks/use-breadcrumbs";

const RENDER_LIMIT = 60;
let breadcrumbRenders = 0;
let caught: Error | null = null;
let consoleError: ReturnType<typeof vi.spyOn>;

/** Breaks a runaway loop (instead of hanging the test) and fails with React's own wording. */
function BreadcrumbLoopGuard() {
  const { items } = useBreadcrumbs();
  breadcrumbRenders += 1;
  if (breadcrumbRenders > RENDER_LIMIT) {
    throw new Error(`Maximum update depth exceeded: breadcrumbs re-rendered more than ${RENDER_LIMIT} times`);
  }
  return <ol data-testid="test-breadcrumbs">{items.map((item, i) => <li key={i} data-href={item.href ?? ""}>{item.label}</li>)}</ol>;
}

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error) { caught = error; }
  render() { return this.state.failed ? <p data-testid="error-boundary">Something went wrong</p> : this.props.children; }
}

const status = (id: string, key: string, name: string, order: number, extra: Record<string, unknown> = {}) => ({
  id, name, statusKey: key, displayOrder: order, description: null, color: null, isFinal: "false",
  actionType: "needs_action", waitingCategory: null, fields: [], ...extra,
});

const STATUSES: Record<"estimate_request" | "project" | "task", ReturnType<typeof status>[]> = {
  estimate_request: [
    status("s-new", "new", "New", 0),
    status("s-est", "estimating", "Estimating", 1),
    status("s-sent", "proposal_sent", "Estimate sent", 2, { actionType: "waiting" }),
    status("s-dec", "decision_received", "Decision Received", 3),
    status("s-lost", "closed_lost", "Closed - Lost", 4, { isFinal: "true" }),
  ],
  project: [
    status("s-new", "ready_to_schedule", "Ready to Schedule", 0),
    status("s-sch", "scheduled", "Scheduled", 1),
    status("s-wc", "work_completed", "Work Completed", 2),
  ],
  task: [
    status("s-new", "new", "New", 0),
    status("s-wc", "work_completed", "Work Completed", 1),
  ],
};
const TYPE_NAMES = { estimate_request: "Estimate Request", project: "Project", task: "Task" } as const;

function detailsFor(typeKey: keyof typeof STATUSES) {
  return {
    ticket: {
      id: "t1", companyId: "c1", customerId: "cust-1", title: "Front entry refresh", description: "", priority: "normal",
      currentStatusId: "s-new", workType: "extra_work", billingBehavior: "invoice_required", dueDate: null, crewId: null,
      routeOrder: null, createdById: "u1", createdAt: "2026-11-01T12:00:00Z", workCompletedDate: null, invoiceCategory: null,
    },
    ticketType: { id: `tt-${typeKey}`, name: TYPE_NAMES[typeKey], color: null, typeKey },
    statuses: STATUSES[typeKey],
    fieldValues: [], statusHistory: [], comments: [],
    customer: { id: "cust-1", name: "Oak Ridge HOA" },
    linkedTickets: [], contractServices: [], contract: null,
  };
}

let details: ReturnType<typeof detailsFor>;

beforeEach(() => {
  breadcrumbRenders = 0;
  caught = null;
  toast.mockClear();
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  Element.prototype.scrollIntoView = vi.fn();
  (globalThis as any).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    let body: unknown = [];
    if (url === "/api/tickets/t1/details") body = details;
    else if (url.startsWith("/api/estimates/by-ticket/")) body = null;
    else if (url === "/api/scheduling-status") body = { schedulingStatusId: null, schedulingStatusIds: [] };
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
});

afterEach(() => {
  cleanup();
  consoleError.mockRestore();
  vi.unstubAllGlobals();
});

function mount(path: string, search = "") {
  window.history.replaceState({}, "", `${path}${search ? `?${search}` : ""}`);
  const loc = memoryLocation({ path, searchPath: search, record: true });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async ({ queryKey }) => (await fetch(String(queryKey[0]))).json() } } });
  render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <Router hook={loc.hook} searchHook={loc.searchHook}>
          <BreadcrumbsProvider>
            <Boundary>
              <AppBreadcrumb />
              <BreadcrumbLoopGuard />
              <TicketDetail />
            </Boundary>
          </BreadcrumbsProvider>
        </Router>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return { last: () => loc.history.at(-1) };
}

async function expectSettledWithoutLoop() {
  await waitFor(() => expect(screen.queryByTestId("header-ticket-identity") ?? screen.queryByTestId("error-boundary")).toBeTruthy());
  expect(caught?.message ?? null).toBeNull();
  await waitFor(() => expect(screen.getByTestId("test-breadcrumbs").textContent).toContain("Front entry refresh"));
  const settled = breadcrumbRenders;
  await new Promise(r => setTimeout(r, 50));
  expect(breadcrumbRenders).toBe(settled);
  expect(caught).toBeNull();
  expect(screen.queryByTestId("error-boundary")).toBeNull();
  const depthErrors = consoleError.mock.calls.filter((args: unknown[]) => args.some((a: unknown) => String(a instanceof Error ? a.message : a).includes("Maximum update depth")));
  expect(depthErrors).toEqual([]);
}

const crumbs = () => within(screen.getByTestId("test-breadcrumbs")).getAllByRole("listitem").map(li => [li.textContent, li.getAttribute("data-href")]);

describe("TicketDetail renders without an update loop", () => {
  for (const typeKey of ["estimate_request", "project", "task"] as const) {
    it(`${typeKey}: opened from the Tickets list`, async () => {
      details = detailsFor(typeKey);
      mount("/dashboard/tickets/t1", "fromTicketsList=1");
      await expectSettledWithoutLoop();
    });

    it(`${typeKey}: opened from a Project Center step with return context`, async () => {
      details = detailsFor(typeKey);
      const isRequest = typeKey === "estimate_request";
      const returnUrl = isRequest ? "/dashboard/estimates?stage=requests" : "/dashboard/projects?view=work";
      const path = isRequest ? "/dashboard/projects/requests/t1" : "/dashboard/projects/jobs/t1";
      const nav = mount(path, new URLSearchParams({ return: returnUrl }).toString());
      await expectSettledWithoutLoop();

      const stepLabel = i18n.t(isRequest ? "projectCenter.steps.requests" : "projectCenter.steps.work");
      expect(crumbs()).toEqual([
        [i18n.t("projectCenter.title"), "/dashboard/projects"],
        [stepLabel, returnUrl],
        ["Front entry refresh", ""],
      ]);
      const back = screen.getByTestId("button-back-project-center");
      expect(back.textContent).toBe(i18n.t("ticketDetail.backToStep", { step: stepLabel }));
      fireEvent.click(back);
      expect(nav.last()).toBe(returnUrl);
    });
  }

  it("estimate_request: guardrails still lock estimate-owned steps and show the legacy badge", async () => {
    details = detailsFor("estimate_request");
    mount("/dashboard/tickets/t1");
    await expectSettledWithoutLoop();
    expect(await screen.findByTestId("badge-legacy-estimate-request")).toBeTruthy();
    expect(screen.getByTestId("overview-step-s-sent").getAttribute("data-estimate-locked")).toBe("true");
    expect(screen.getByTestId("overview-step-s-dec").getAttribute("data-estimate-locked")).toBe("true");
    expect(screen.getByTestId("overview-step-s-lost").getAttribute("data-estimate-locked")).toBeNull();
  });
});
