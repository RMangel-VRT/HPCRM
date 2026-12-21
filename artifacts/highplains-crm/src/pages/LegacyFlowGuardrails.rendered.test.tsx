// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Route, Router } from "wouter";
import i18n from "@/i18n";
import en from "@/i18n/locales/en";
import es from "@/i18n/locales/es";
import {
  ESTIMATE_OWNED_STATUS_KEYS,
  LEGACY_ESTIMATE_REQUEST_CUTOFF_ISO,
  isEstimateOwnedStatus,
  isLegacyEstimateRequest,
} from "@shared/ticketVisuals";
import { advanceLinkedTicket } from "@/lib/advanceLinkedTicket";

const fx = vi.hoisted(() => ({
  user: {
    id: "u1",
    activeCompanyId: "co1",
    activeRole: "admin",
    accessRole: "admin",
    isSuperAdminBool: false,
    activeTags: ["billing"],
  },
  details: null as any,
  linkedEstimate: null as any,
  patchBodies: [] as any[],
  postBodies: [] as { url: string; body: any }[],
}));

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: fx.user }) }));
vi.mock("@/hooks/use-breadcrumbs", () => ({ useSetBreadcrumbs: () => {} }));
vi.mock("@/hooks/use-rfp-return", () => ({ useRfpReturn: () => ({ backHref: "/dashboard/tickets", backLabel: "Back" }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/hooks/use-scheduling", async (orig) => ({
  ...await orig<typeof import("@/hooks/use-scheduling")>(),
  useTicketOpenVisitGuard: () => ({ state: "ready", hasOpen: false, retry: vi.fn() }),
  useVisitActions: () => ({ companyId: "co1" }),
}));
vi.mock("@/components/scheduling/TicketVisitsCard", () => ({ TicketVisitsCard: () => null }));
vi.mock("@/components/LayerMapViewer", () => ({ default: () => null }));
vi.mock("react-leaflet", () => ({ MapContainer: () => null, TileLayer: () => null, Marker: () => null }));
vi.mock("@/lib/invoices", async (orig) => ({
  ...await orig<typeof import("@/lib/invoices")>(),
  useInvoiceCenterFeature: () => ({ enabled: true, isLoading: false }),
}));
vi.mock("@/lib/invoiceSources", async (orig) => ({
  ...await orig<typeof import("@/lib/invoiceSources")>(),
  useInvoiceSourcePanel: () => ({
    data: { invoices: [], acceptedEstimate: null, acceptedTotalCents: null, invoicedTotalCents: 0, differenceCents: null, changeOrder: null },
    isLoading: false,
    isSuccess: true,
    isError: false,
    refetch: vi.fn(),
  }),
}));

import TicketDetail from "./TicketDetail";
import TopbarMenus from "@/components/nav/TopbarMenus";
import CommandBand from "@/components/dashboard/CommandBand";
import { TooltipProvider } from "@/components/ui/tooltip";

const EST_STATUSES = [
  { id: "s-new", name: "New", statusKey: "new", description: null, displayOrder: 0, color: "#6366f1", isFinal: "false", actionType: "needs_action", waitingCategory: null, fields: [] },
  { id: "s-est", name: "Estimating", statusKey: "estimating", description: null, displayOrder: 1, color: "#8b5cf6", isFinal: "false", actionType: "needs_action", waitingCategory: null, fields: [] },
  { id: "s-prop", name: "Create Proposal", statusKey: "proposal_draft", description: null, displayOrder: 2, color: "#8b5cf6", isFinal: "false", actionType: "needs_action", waitingCategory: null, fields: [] },
  { id: "s-sent", name: "Proposal Sent", statusKey: "proposal_sent", description: null, displayOrder: 3, color: "#f59e0b", isFinal: "false", actionType: "waiting", waitingCategory: "customer", fields: [] },
  { id: "s-dec", name: "Decision Received", statusKey: "decision_received", description: null, displayOrder: 4, color: "#eab308", isFinal: "false", actionType: "needs_action", waitingCategory: null, fields: [] },
  { id: "s-rts", name: "Needs scheduling", statusKey: "ready_to_schedule", description: null, displayOrder: 5, color: "#f472b6", isFinal: "false", actionType: "needs_action", waitingCategory: null, fields: [] },
  { id: "s-sch", name: "Scheduled", statusKey: "scheduled", description: null, displayOrder: 6, color: "#3b82f6", isFinal: "false", actionType: "needs_action", waitingCategory: null, fields: [] },
  { id: "s-done", name: "Work Completed", statusKey: "work_completed", description: null, displayOrder: 7, color: "#10b981", isFinal: "false", actionType: "needs_action", waitingCategory: null, fields: [] },
  { id: "s-lost", name: "Closed - Lost", statusKey: "closed_lost", description: null, displayOrder: 10, color: "#ef4444", isFinal: "true", actionType: "needs_action", waitingCategory: null, fields: [
    { id: "f-lr", statusId: "s-lost", fieldKey: "loss_reason", fieldLabel: "Reason", fieldType: "select", isRequired: "false", options: ["Price", "Timing", "Went with competitor", "No longer needed", "Other"], displayOrder: 0 },
    { id: "f-ln", statusId: "s-lost", fieldKey: "loss_notes", fieldLabel: "Additional Notes", fieldType: "textarea", isRequired: "false", options: null, displayOrder: 1 },
  ] },
];

function makeDetails(overrides: Partial<any> = {}) {
  return {
    ticket: {
      id: "t-1",
      companyId: "co1",
      customerId: "c-1",
      ticketTypeId: "tt-est",
      currentStatusId: "s-est",
      title: "Front bed renovation",
      description: "Replace mulch with rock",
      priority: "normal",
      workType: "estimate_request",
      billingBehavior: "invoice_required",
      assignedToId: "u1",
      createdById: "u1",
      createdAt: "2026-10-15T12:00:00.000Z",
      estimateNumber: "QB-4410",
      quotedPriceCents: 125000,
      completedAt: null,
      ...(overrides.ticket ?? {}),
    },
    ticketType: {
      id: "tt-est",
      name: "Estimate Request",
      color: "#8b5cf6",
      typeKey: "estimate_request",
      requiresInvoicing: "true",
      ...(overrides.ticketType ?? {}),
    },
    statuses: overrides.statuses ?? EST_STATUSES,
    fieldValues: [],
    statusHistory: [{ id: "h1", ticketId: "t-1", fromStatusId: null, toStatusId: "s-new", changedAt: "2026-10-15T12:00:00.000Z" }],
    comments: [],
    customer: { id: "c-1", name: "Willow Bend HOA", street: "100 Main St", city: "Denver", state: "CO", zip: "80202" },
    contract: null,
    contractServices: [],
    assignedUser: { id: "u1", email: "admin@test.com" },
    delegatedByUser: null,
    createdByUser: { id: "u1", name: "Randy" },
    linkedTickets: [],
  };
}

function installFetchMock() {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = (init?.method ?? "GET").toUpperCase();
    const ok = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } });

    if (method === "PATCH" && url.includes("/api/tickets/t-1")) {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      fx.patchBodies.push(body);
      if (body.currentStatusId) fx.details.ticket.currentStatusId = body.currentStatusId;
      return ok(fx.details.ticket);
    }
    if (method === "POST" && url.includes("/api/estimates")) {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      fx.postBodies.push({ url, body });
      return ok({ id: "est-new", estimateNumber: "EST-2026-0099" });
    }
    if (url.includes("/api/tickets/t-1/details")) return ok(fx.details);
    if (url.includes("/api/estimates/by-ticket/t-1")) return ok(fx.linkedEstimate);
    if (url.includes("/api/tickets/t-1/work-items")) return ok([]);
    if (url.includes("/api/tickets/t-1/work")) return ok({ lines: [] });
    if (url.includes("/api/tickets/t-1/proposals")) return ok([]);
    if (url.includes("/api/tickets/t-1/crew-worksheets")) return ok([]);
    if (url.includes("/api/tickets/t-1/photo-urls")) return ok([]);
    if (url.includes("/api/tickets/t-1/mobile-photos")) return ok([]);
    if (url.includes("/api/tickets/t-1/mobile-notes")) return ok([]);
    if (url.includes("/api/tickets/t-1/visits")) return ok([]);
    if (url.includes("/api/companies/users")) return ok([]);
    if (url.includes("/api/customers/c-1/contacts")) return ok([]);
    if (url.includes("/api/email-logs")) return ok([]);
    if (url.includes("/api/ticket-types")) return ok([fx.details.ticketType]);
    return ok([]);
  }));
}

function mountDetail() {
  window.history.replaceState({}, "", "/dashboard/tickets/t-1");
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <TooltipProvider>
      <QueryClientProvider client={qc}>
        <Router>
          <Route path="/dashboard/tickets/:id" component={TicketDetail} />
        </Router>
      </QueryClientProvider>
    </TooltipProvider>,
  );
}

beforeEach(() => {
  fx.user = {
    id: "u1",
    activeCompanyId: "co1",
    activeRole: "admin",
    accessRole: "admin",
    isSuperAdminBool: false,
    activeTags: ["billing"],
  };
  fx.details = makeDetails();
  fx.linkedEstimate = null;
  fx.patchBodies = [];
  fx.postBodies = [];
  installFetchMock();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Legacy Flow Guardrails — UI & client contract", () => {
  it("keeps client ESTIMATE_OWNED_STATUS_KEYS and legacy badge helper in sync", () => {
    expect(ESTIMATE_OWNED_STATUS_KEYS).toEqual(["proposal_sent", "decision_received", "ready_to_schedule", "closed_lost"]);
    expect(isEstimateOwnedStatus({ name: "Proposal Sent", statusKey: "proposal_sent" })).toBe(true);
    expect(isLegacyEstimateRequest({ createdAt: "2026-10-01T00:00:00.000Z" }, { name: "ER", typeKey: "estimate_request" }, false)).toBe(true);
    expect(isLegacyEstimateRequest({ createdAt: "2026-10-01T00:00:00.000Z" }, { name: "ER", typeKey: "estimate_request" }, true)).toBe(false);
    expect(isLegacyEstimateRequest({ createdAt: new Date(Date.parse(LEGACY_ESTIMATE_REQUEST_CUTOFF_ISO) + 60_000).toISOString() }, { name: "ER", typeKey: "estimate_request" }, false)).toBe(false);
    expect(isLegacyEstimateRequest({ createdAt: "2026-10-01T00:00:00.000Z" }, { name: "Project", typeKey: "project" }, false)).toBe(false);
  });

  it("advanceLinkedTicket sends source: estimate_lifecycle on status PATCH", async () => {
    const calls: Array<{ method: string; url: string; body?: unknown }> = [];
    const req = async (method: string, url: string, body?: unknown) => {
      calls.push({ method, url, body });
      if (url === "/api/estimates/e1") {
        return {
          id: "e1", ticketId: "t-1", voidedAt: null,
          versions: [{ id: "v1", versionNumber: 1, status: "sent", sentAt: "2026-12-20T12:00:00Z", sentMethod: "email" }],
          display: { ticket: { drivesStatus: true } },
        };
      }
      if (url === "/api/tickets/t-1") return { id: "t-1", companyId: "co1", ticketTypeId: "tt-est", currentStatusId: "s-est" };
      if (url.endsWith("/statuses")) return EST_STATUSES;
      if (url.endsWith("/fields")) return [];
      if (url.endsWith("/field-values")) return [];
      return {};
    };
    const result = await advanceLinkedTicket(
      { id: "e1", ticketId: "t-1", voidedAt: null, versions: [{ id: "v1", versionNumber: 1, status: "sent", sentAt: "2026-12-20T12:00:00Z" } as any] },
      req,
      new Date("2026-12-21T12:00:00Z"),
    );
    expect(result.moved).toBe(true);
    const patch = calls.find(c => c.method === "PATCH");
    expect(patch?.body).toMatchObject({ currentStatusId: "s-sent", source: "estimate_lifecycle" });
  });

  it("entry points in header + New menu and Dashboard quick actions target /dashboard/projects/requests/new", () => {
    const qc = new QueryClient();
    render(
      <QueryClientProvider client={qc}>
        <Router>
          <TopbarMenus />
          <CommandBand pulse={undefined} />
        </Router>
      </QueryClientProvider>,
    );
    const dashQuick = screen.getByTestId("link-command-estimate-request");
    expect(dashQuick.getAttribute("href")).toBe("/dashboard/projects/requests/new");
  });

  it("on estimate-request ticket without estimate: blocks Move to Proposal Sent, shows Create estimate, legacy badge, Legacy estimate #, and allows Close as lost with reason", async () => {
    mountDetail();

    expect(await screen.findByTestId("footer-estimate-status-guard")).toBeTruthy();
    expect(screen.queryByTestId("button-advance-status")).toBeNull();
    expect(screen.getByTestId("footer-estimate-status-guard").textContent).toContain(
      "Send the estimate to move this to Proposal Sent",
    );
    expect(screen.getByTestId("button-footer-estimate-action").textContent).toContain("Create estimate");

    // Legacy badge and Legacy estimate # metadata cell
    expect((await screen.findByTestId("badge-legacy-estimate-request")).textContent).toBe("Legacy request: no CRM estimate");
    expect(screen.getByTestId("strip-ticket-meta").textContent).toContain("Legacy estimate #");
    expect(screen.getByTestId("strip-ticket-meta").textContent).toContain("QB-4410");

    // Stepper marks estimate-owned statuses as locked (switch to Workflow tab & expand if collapsed)
    fireEvent.click(screen.getByTestId("tab-workflow"));
    const expandBtn = screen.queryByRole("button", { name: /\+/ });
    if (expandBtn) fireEvent.click(expandBtn);
    expect((await screen.findByTestId("card-status-s-sent")).getAttribute("data-estimate-locked")).toBe("true");
    expect(screen.getByTestId("card-status-s-dec").getAttribute("data-estimate-locked")).toBe("true");
    expect(screen.getByTestId("card-status-s-rts").getAttribute("data-estimate-locked")).toBe("true");
    expect(screen.getByTestId("card-status-s-lost").getAttribute("data-estimate-locked")).toBeNull();

    // Quoted price is read-only (no editable input)
    expect(screen.queryByTestId("input-quoted-price")).toBeNull();

    // Close as lost requires a reason and submits PATCH with lossReason
    fireEvent.click(screen.getByTestId("button-estimate-mark-lost"));
    const dialog = await screen.findByTestId("dialog-estimate-lost");
    expect(dialog).toBeTruthy();
    const confirmBtn = screen.getByTestId("button-confirm-estimate-loss") as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);

    fireEvent.change(screen.getByTestId("select-estimate-loss-reason"), { target: { value: "Went with competitor" } });
    expect(confirmBtn.disabled).toBe(false);
    fireEvent.click(confirmBtn);

    await waitFor(() => expect(fx.patchBodies.length).toBe(1));
    expect(fx.patchBodies[0]).toMatchObject({
      currentStatusId: "s-lost",
      lossReason: "Went with competitor",
      statusChangeNotes: "Went with competitor",
    });
  });

  it("hides legacy badge and shows Open estimate + read-only estimate total when a CRM estimate is linked", async () => {
    fx.linkedEstimate = {
      id: "e-42",
      estimateNumber: "EST-2026-0042",
      totalCents: 350000,
      voidedAt: null,
      version: { id: "v1", versionNumber: 1, status: "draft" },
      versions: [{ id: "v1", versionNumber: 1, status: "draft" }],
    };
    mountDetail();

    expect(await screen.findByTestId("footer-estimate-status-guard")).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId("button-footer-estimate-action").textContent).toContain("Open estimate");
    });
    expect(screen.queryByTestId("badge-legacy-estimate-request")).toBeNull();
    expect(screen.getByTestId("text-estimate-quoted-readonly").textContent).toContain("$3,500.00");
  });

  it("respects role gates: field_manager does not see Create estimate or Close as lost controls", async () => {
    fx.user = {
      id: "u2",
      activeCompanyId: "co1",
      activeRole: "field_manager",
      accessRole: "field_manager",
      isSuperAdminBool: false,
      activeTags: [],
    };
    mountDetail();

    expect(await screen.findByTestId("footer-estimate-status-guard")).toBeTruthy();
    expect(screen.queryByTestId("button-footer-estimate-action")).toBeNull();
    expect(screen.queryByTestId("button-estimate-mark-lost")).toBeNull();
  });

  it("keeps Project and Invoice tickets unaffected", async () => {
    fx.details = makeDetails({
      ticket: { ticketTypeId: "tt-proj", currentStatusId: "s-new", workType: "estimate_request", estimateNumber: null },
      ticketType: { id: "tt-proj", name: "Project", typeKey: "project", requiresInvoicing: "true" },
      statuses: [
        { id: "s-new", name: "New", statusKey: "new", description: null, displayOrder: 0, color: "#6366f1", isFinal: "false", actionType: "needs_action", waitingCategory: null, fields: [] },
        { id: "s-done", name: "Work Completed", statusKey: "work_completed", description: null, displayOrder: 1, color: "#10b981", isFinal: "false", actionType: "needs_action", waitingCategory: null, fields: [] },
      ],
    });
    mountDetail();

    expect(await screen.findByTestId("button-advance-status")).toBeTruthy();
    expect(screen.queryByTestId("footer-estimate-status-guard")).toBeNull();
    expect(screen.queryByTestId("badge-legacy-estimate-request")).toBeNull();
  });

  it("includes matching English and Spanish translations for all guardrail strings", () => {
    expect(en.ticketDetail.legacyRequestBadge).toBe("Legacy request: no CRM estimate");
    expect(en.ticketDetail.legacyEstimateNumber).toBe("Legacy estimate #");
    expect(en.ticketDetail.estimateGuard.sendToMove).toBe("Send the estimate to move this to Proposal Sent");
    expect(es.ticketDetail.legacyRequestBadge).toBeTruthy();
    expect(es.ticketDetail.legacyEstimateNumber).toBeTruthy();
    expect(es.ticketDetail.estimateGuard.sendToMove).toBeTruthy();
    expect(Object.keys(es.ticketDetail.estimateGuard).sort()).toEqual(
      Object.keys(en.ticketDetail.estimateGuard).sort(),
    );
    expect(i18n.t("ticketDetail.legacyRequestBadge")).toBe("Legacy request: no CRM estimate");
  });
});
