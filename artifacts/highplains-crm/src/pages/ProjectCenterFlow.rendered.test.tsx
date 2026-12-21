// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import "@/i18n";
import en from "@/i18n/locales/en";
import es from "@/i18n/locales/es";

const toastSpy = vi.fn();
const authUser = {
  id: "u1",
  name: "Ben Cole",
  email: "ben@test.com",
  activeCompanyId: "c1",
  activeRole: "admin",
  accessRole: "admin",
};

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: authUser }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: toastSpy }) }));
vi.mock("@/hooks/use-breadcrumbs", () => ({ useSetBreadcrumbs: () => {} }));
vi.mock("@/lib/queryClient", async (orig) => {
  const actual = await orig<typeof import("@/lib/queryClient")>();
  return { ...actual, apiRequest: vi.fn() };
});

import { apiRequest } from "@/lib/queryClient";
import { ProjectCenterNewButton } from "@/components/projectCenter/ProjectCenterNewButton";
import CommandBand from "@/components/dashboard/CommandBand";
import { TicketEditCustomerPicker } from "@/components/tickets/TicketEditFields";
import { TicketEstimatePanel } from "@/components/estimates/TicketEstimatePanel";
import NewEstimateRequestPage from "./NewEstimateRequestPage";

function ok(body: unknown) {
  return Promise.resolve({
    ok: true,
    status: 200,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  } as unknown as Response);
}

function wrap(ui: React.ReactNode, path = "/dashboard/projects") {
  const qc = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        queryFn: async ({ queryKey }) => {
          const res = await fetch(String(queryKey[0]));
          return res.json();
        },
      },
    },
  });
  const loc = memoryLocation({ path, record: true });
  render(
    <QueryClientProvider client={qc}>
      <Router hook={loc.hook}>{ui}</Router>
    </QueryClientProvider>,
  );
  return { qc, loc };
}

beforeEach(() => {
  vi.clearAllMocks();
  authUser.accessRole = "admin";
  authUser.activeRole = "admin";
});

afterEach(() => {
  cleanup();
});

describe("Project Center Finish the Flow", () => {
  it("renders the New split button, navigates to native request form with prefilled manager, and opens New estimate dialog", async () => {
    const user = userEvent.setup();
    const { loc } = wrap(
      <ProjectCenterNewButton
        returnUrl="/dashboard/projects?view=work"
        assigneeName="Ben Cole"
      />,
      "/dashboard/projects?view=work",
    );

    fireEvent.click(screen.getByTestId("button-project-center-new"));
    expect(loc.history?.at(-1)).toBe(
      "/dashboard/projects/requests/new?return=%2Fdashboard%2Fprojects%3Fview%3Dwork&assigneeName=Ben+Cole",
    );

    await user.click(screen.getByTestId("button-project-center-new-menu"));
    await user.click(await screen.findByTestId("menu-new-estimate"));
    expect(await screen.findByTestId("dialog-new-estimate")).toBeTruthy();
  });

  it("hides ProjectCenterNewButton for non-admin / non-office roles", () => {
    authUser.accessRole = "field";
    authUser.activeRole = "field";
    wrap(<ProjectCenterNewButton returnUrl="/dashboard/projects" />);
    expect(screen.queryByTestId("project-center-new-split")).toBeNull();
  });

  it("points Dashboard Estimate Request quick action to the native Project Center form", () => {
    wrap(
      <CommandBand
        accessRole="admin"
        companyName="High Plains"
        activeJobs={3}
        needsScheduling={1}
        overdue={0}
      />,
      "/dashboard",
    );
    expect(screen.getByTestId("link-command-estimate-request").getAttribute("href")).toBe(
      "/dashboard/projects/requests/new",
    );
  });

  it("renders native estimate request form inside Project Center shell, hides inactive customers, pre-fills assignee, and lands on Project Center detail", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/customers/search")) {
        return ok([
          { id: "cust-active", name: "Aspen Ridge HOA", street: "100 Pine St", city: "Denver", state: "CO", zip: "80202", active: "true", status: "active", isParent: "false", parentCustomerId: null },
          { id: "cust-mismatch", name: "Vistas HOA Montbello", street: "200 Elm St", city: "Denver", state: "CO", zip: "80239", active: "false", status: "active", isParent: "false", parentCustomerId: null },
          { id: "cust-inactive", name: "O'Reilly", street: "300 Oak St", city: "Denver", state: "CO", zip: "80210", active: "false", status: "inactive", isParent: "false", parentCustomerId: null },
        ]);
      }
      if (url.includes("/api/ticket-types")) {
        return ok([{ id: "tt-est", name: "Estimate Request", typeKey: "estimate_request", isActive: "true" }]);
      }
      if (url.includes("/api/companies/users")) {
        return ok([{ companyUser: { userId: "u1", role: "admin" }, user: { id: "u1", name: "Ben Cole", email: "ben@test.com" }, isSuperAdmin: false }]);
      }
      if (url.includes("/api/projects/counts")) {
        return ok({ requests: 2, estDrafts: 1, estSent: 0, estAccepted: 0, estDeclined: 0, readyToSchedule: 0, scheduled: 0, inProgress: 0, needsBilling: 0, closed: 0 });
      }
      return ok({});
    });

    vi.mocked(apiRequest).mockImplementation((method, url) => {
      if (method === "POST" && url === "/api/tickets") {
        return ok({ id: "req-99" });
      }
      return ok({});
    });

    const { loc } = wrap(
      <NewEstimateRequestPage />,
      "/dashboard/projects/requests/new?return=%2Fdashboard%2Festimates%3Fstage%3Drequests&assigneeName=Ben+Cole",
    );

    // Shell & breadcrumb
    expect(screen.getByTestId("page-new-estimate-request")).toBeTruthy();
    expect(screen.getByTestId("flow-all")).toBeTruthy();
    expect(screen.getByTestId("step-band-crumb").textContent).toContain("Project Center");
    expect(screen.getByTestId("step-band-crumb").textContent).toContain("Requests");
    expect(screen.getByTestId("step-band-crumb").textContent).toContain("New request");

    // Customer search filters out inactive/mismatched customers
    fireEvent.change(screen.getByTestId("input-request-customer"), { target: { value: "HOA" } });
    const activeOpt = await screen.findByTestId("option-customer-cust-active");
    expect(activeOpt).toBeTruthy();
    expect(screen.queryByTestId("option-customer-cust-mismatch")).toBeNull();
    expect(screen.queryByTestId("option-customer-cust-inactive")).toBeNull();
    fireEvent.mouseDown(activeOpt);

    // Default property address displayed (work-location ownership: left blank -> submits null)
    expect(screen.getByTestId("text-default-property-address").textContent).toContain("100 Pine St, Denver CO 80202");

    // Fill title and scheduleBy, leave location blank, submit
    fireEvent.change(screen.getByTestId("input-request-title"), { target: { value: "Patio replacement" } });
    fireEvent.change(screen.getByTestId("input-request-schedule-by"), { target: { value: "2026-05-15" } });

    await waitFor(() => expect(screen.getByTestId("select-request-assignee").textContent).toContain("Ben Cole"));

    fireEvent.click(screen.getByTestId("button-submit-request"));

    await waitFor(() => {
      expect(loc.history?.at(-1)).toBe(
        "/dashboard/projects/requests/req-99?return=%2Fdashboard%2Festimates%3Fstage%3Drequests",
      );
    });

    const postCall = vi.mocked(apiRequest).mock.calls.find(([m, u]) => m === "POST" && u === "/api/tickets");
    expect(postCall?.[2]).toMatchObject({
      ticketTypeId: "tt-est",
      customerId: "cust-active",
      workType: "estimate_request",
      title: "Patio replacement",
      assignedToId: "u1",
      scheduleBy: "2026-05-15",
      locationLabel: null,
      locationDescription: null,
    });

    fetchSpy.mockRestore();
  });

  it("shows an Inactive badge when editing an existing ticket whose customer is inactive", () => {
    wrap(
      <TicketEditCustomerPicker
        companyId="c1"
        customer={{ id: "c-old", name: "Vistas HOA Montbello", active: "false", status: "active" } as never}
        onChange={() => {}}
      />,
    );
    expect(screen.getByTestId("select-edit-customer").textContent).toContain("Vistas HOA Montbello");
    expect(screen.getByTestId("badge-inactive-customer").textContent).toBe("Inactive");
  });

  it("preserves Project Center return context on TicketEstimatePanel Open estimate link", async () => {
    vi.mocked(apiRequest).mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve({
        id: "est-42",
        estimateNumber: "EST-0042",
        title: "Courtyard pavers",
        voidedAt: null,
        totalCents: 1250000,
        version: { id: "v1", versionNumber: 1, status: "sent" },
        versions: [
          {
            id: "v1",
            versionNumber: 1,
            status: "sent",
            totalCents: 1250000,
            sentAt: "2026-05-01T00:00:00Z",
            sentMethod: "email",
            createdAt: "2026-05-01T00:00:00Z",
            updatedAt: "2026-05-01T00:00:00Z",
          },
        ],
      }),
    } as unknown as Response);

    wrap(
      <TicketEstimatePanel
        ticket={{ id: "t-42", customerId: "cust-1", title: "Courtyard", currentStatusId: "s1" }}
        ticketType={{ name: "Estimate Request", typeKey: "estimate_request" }}
        statuses={[{ id: "s1", statusKey: "new" }]}
        projectCenterOrigin="/dashboard/estimates?stage=requests"
      />,
      "/dashboard/projects/requests/t-42",
    );

    const openLink = await screen.findByTestId("link-open-estimate");
    expect(openLink.getAttribute("href")).toBe(
      "/dashboard/estimates/builder/est-42?return=%2Fdashboard%2Festimates%3Fstage%3Drequests",
    );
  });

  it("keeps en and es translations in parity for all new Project Center flow strings", () => {
    expect(Object.keys(en.projectCenter.newButton).sort()).toEqual(Object.keys(es.projectCenter.newButton).sort());
    expect(Object.keys(en.projectCenter.newRequest).sort()).toEqual(Object.keys(es.projectCenter.newRequest).sort());
    expect(en.ticketDetail.backToStep).toContain("{{step}}");
    expect(es.ticketDetail.backToStep).toContain("{{step}}");
  });
});
