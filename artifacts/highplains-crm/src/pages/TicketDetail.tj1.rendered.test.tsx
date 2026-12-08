// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Route, Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { TooltipProvider } from "@/components/ui/tooltip";

const toast = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: {
      id: "u1",
      activeCompanyId: "c1",
      activeRole: "admin",
      accessRole: "admin",
      isSuperAdminBool: false,
      activeTags: ["billing"],
    },
  }),
}));

import TicketDetail from "./TicketDetail";
import { BreadcrumbsProvider } from "@/hooks/use-breadcrumbs";

let details: any;
const calls: { method: string; url: string; body?: any }[] = [];

function renderTicketDetail() {
  const qc = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        queryFn: async ({ queryKey }) => {
          const url = String(queryKey.join("/")).replace(/\/+/g, "/");
          const res = await fetch(url);
          return res.json();
        },
      },
    },
  });
  const loc = memoryLocation({ path: "/dashboard/tickets/t1", static: true });
  return render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <BreadcrumbsProvider>
          <Router hook={loc.hook}>
            <TicketDetail />
          </Router>
        </BreadcrumbsProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  calls.length = 0;
  toast.mockClear();
  details = {
    ticket: {
      id: "t1",
      companyId: "c1",
      customerId: "cust-1",
      title: "Fix broken valve",
      description: "",
      priority: "normal",
      currentStatusId: "s-new",
      workType: "extra_work",
      billingBehavior: "invoice_required",
      mobileStatus: "in_progress",
      dueDate: null,
      crewId: null,
      routeOrder: null,
      createdById: "u1",
      createdAt: "2026-12-01T12:00:00Z",
      workCompletedDate: null,
      invoiceCategory: null,
    },
    ticketType: { id: "tt-task", name: "Task", color: null, typeKey: "task" },
    statuses: [
      { id: "s-new", name: "New", statusKey: "new", displayOrder: 0, description: null, color: null, isFinal: "false", actionType: "needs_action", waitingCategory: null, fields: [] },
      {
        id: "s-wc",
        name: "Work Completed",
        statusKey: "work_completed",
        displayOrder: 1,
        description: null,
        color: null,
        isFinal: "false",
        actionType: "needs_action",
        waitingCategory: null,
        fields: [
          { id: "f-date", fieldKey: "completion_date", fieldLabel: "Completion Date", fieldType: "date", isRequired: "true", options: null, displayOrder: 0 },
          { id: "f-hours", fieldKey: "actual_hours", fieldLabel: "Actual Hours", fieldType: "number", isRequired: "false", options: null, displayOrder: 1 },
        ],
      },
      { id: "s-rfb", name: "Ready to invoice", statusKey: "ready_for_billing", displayOrder: 2, description: null, color: null, isFinal: "false", actionType: "needs_action", waitingCategory: null, fields: [] },
    ],
    fieldValues: [
      { id: "fv-legacy", ticketId: "t1", fieldId: "f-date", value: "sometime last week" },
    ],
    statusHistory: [],
    comments: [],
    customer: { id: "cust-1", name: "Oak Ridge HOA" },
    linkedTickets: [],
    contractServices: [],
  };

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });

      let body: unknown = [];
      if (url === "/api/tickets/t1/details") body = details;
      else if (url === "/api/estimates/by-ticket/t1") body = null;
      else if (url === "/api/scheduling-status") body = { schedulingStatusId: null, schedulingStatusIds: [] };
      else if (method === "PATCH" && url === "/api/tickets/t1") {
        const parsed = JSON.parse(String(init?.body));
        details.ticket.currentStatusId = parsed.currentStatusId;
        body = details.ticket;
      }

      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("TicketDetail TJ1 quick fixes", () => {
  it("renders On site badge when mobileStatus is in_progress and shows the workflow stepper at top of Overview", async () => {
    renderTicketDetail();

    expect(await screen.findByTestId("badge-on-site")).toBeTruthy();
    expect(screen.getByTestId("overview-workflow-stepper")).toBeTruthy();

    // Clicking a step in Overview stepper switches to Workflow tab
    fireEvent.click(screen.getByTestId("overview-step-s-rfb"));
    expect(await screen.findByTestId("panel-status-s-rfb")).toBeTruthy();
  });

  it("hides On site badge when mobileStatus is not in_progress", async () => {
    details.ticket.mobileStatus = "completed";
    renderTicketDetail();

    expect(await screen.findByTestId("overview-workflow-stepper")).toBeTruthy();
    expect(screen.queryByTestId("badge-on-site")).toBeNull();
  });

  it("uses a native date input on Task tickets, shows legacy text + 60-day warning, and sends one atomic PATCH with fieldValues", async () => {
    renderTicketDetail();

    const advanceBtn = await screen.findByTestId("button-advance-status");
    fireEvent.click(advanceBtn);

    const dateInput = (await screen.findByTestId("input-field-completion_date")) as HTMLInputElement;
    expect(dateInput.type).toBe("date");
    expect(dateInput.value).toBe("");

    // Unparseable legacy value is preserved visibly beneath the date input
    expect(screen.getByTestId("legacy-date-completion_date").textContent).toContain("sometime last week");

    // Enter a date far in the future (> 60 days from today) -> shows non-blocking warning
    fireEvent.change(dateInput, { target: { value: "2028-12-06" } });
    expect(screen.getByTestId("date-warning-completion_date").textContent).toContain("days from today");

    const hoursInput = screen.getByTestId("input-field-actual_hours") as HTMLInputElement;
    fireEvent.change(hoursInput, { target: { value: "3.5" } });

    calls.length = 0;
    fireEvent.click(screen.getByTestId("button-confirm-status"));

    await waitFor(() => {
      const patches = calls.filter(c => c.method === "PATCH" && c.url === "/api/tickets/t1");
      expect(patches).toHaveLength(1);
    });

    // Zero PUT /field-values calls — fields were sent atomically inside PATCH
    expect(calls.filter(c => c.method === "PUT")).toHaveLength(0);
    const patchCall = calls.find(c => c.method === "PATCH" && c.url === "/api/tickets/t1")!;
    expect(patchCall.body).toMatchObject({
      currentStatusId: "s-wc",
      fieldValues: expect.arrayContaining([
        { fieldId: "f-date", value: "2028-12-06" },
        { fieldId: "f-hours", value: "3.5" },
      ]),
    });
  });
});
