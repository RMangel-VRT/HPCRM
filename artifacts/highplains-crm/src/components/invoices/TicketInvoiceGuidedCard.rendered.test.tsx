// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { Router, Route } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { I18nextProvider } from "react-i18next";
import i18n from "@/i18n";
import { queryClient } from "@/lib/queryClient";
import { TicketInvoiceGuidedCard } from "./TicketInvoiceGuidedCard";
import InvoiceEditor from "@/pages/InvoiceEditor";
import type { InvoiceDetailDto } from "@/lib/invoices";

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: {
      id: "user-1",
      name: "Billing Admin",
      email: "billing@highplains.test",
      activeCompanyId: "co-1",
      activeRole: "admin",
    },
  }),
}));

vi.mock("@/lib/invoices", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/invoices")>();
  return {
    ...actual,
    useInvoiceCenterFeature: () => ({ enabled: true, loading: false, isLoading: false }),
  };
});

function baseInvoice(overrides: Partial<InvoiceDetailDto> = {}): InvoiceDetailDto {
  return {
    id: "inv-1",
    companyId: "co-1",
    customerId: "cust-1",
    customerName: "Acme HOA",
    customerStreet: "100 Main St",
    customerCity: "Denver",
    customerState: "CO",
    customerZip: "80202",
    customerEmail: "ap@acme.test",
    customerBillingEmails: ["ap@acme.test"],
    number: "PR-1042",
    invoicePrefix: "PR",
    kind: "job",
    title: "Irrigation repair",
    status: "draft",
    subtotalCents: 17000,
    discountType: null,
    discountValue: null,
    discountLabel: null,
    discountCents: 0,
    fuelSurchargeEnabled: false,
    fuelSurchargeBasisPoints: 0,
    fuelSurchargeCents: 0,
    crmTotalCents: 17000,
    taxCents: null,
    qboTotalCents: null,
    memo: "Work completed 2026-07-15 — Fixed zone 4",
    poNumber: null,
    dueDate: "2026-08-14",
    issuedAt: null,
    sentAt: null,
    deliveryState: "not_sent",
    paymentState: "unpaid",
    qboInvoiceId: null,
    qboSyncStatus: "not_pushed",
    qboSyncError: null,
    qboLastSyncedAt: null,
    qboBalanceCents: null,
    revisionOfId: null,
    replacedById: null,
    estimateId: null,
    estimateNumber: null,
    estimateVersionId: null,
    estimateAcceptedTotalCents: null,
    estimateTotalAcknowledgedAt: null,
    supplementOfEstimateVersionId: null,
    supplementExpectedCents: null,
    builtFromRecordedWork: true,
    workChangedSinceDraft: false,
    markedSent: null,
    lines: [
      {
        id: "line-1",
        invoiceId: "inv-1",
        sortOrder: 0,
        category: "landscape_labor",
        description: "Landscape labor",
        unit: "hr",
        quantity: "2.00",
        rateCents: 8500,
        amountCents: 17000,
        sourceType: "ticket_work_line",
        sourceId: "tkt-1",
        sectionLabel: null,
        rateKey: "landscape_labor",
        termId: null,
        rateSource: "rate_card",
        resolvedRateCents: 8500,
        overridden: false,
      },
    ],
    pushReadiness: { ready: true, problems: [], warnings: [] },
    events: [],
    sends: [],
    updatedAt: "2026-07-15T18:00:00.000Z",
    createdAt: "2026-07-15T18:00:00.000Z",
    ...overrides,
  } as InvoiceDetailDto;
}

describe("TJ3 — TicketInvoiceGuidedCard & InvoiceEditor Back to ticket", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    queryClient.clear();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  function mockInvoiceFetch(inv: InvoiceDetailDto, extra?: (url: string, init?: RequestInit) => Response | null) {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (extra) {
        const custom = extra(url, init);
        if (custom) return custom;
      }
      if (url.includes("/api/invoices/inv-1")) {
        return new Response(JSON.stringify(inv), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/api/invoices")) {
        return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/api/settings")) {
        return new Response(JSON.stringify({ featureFlags: '{"invoiceCenter":true}' }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
  }

  it("renders Step 1 draft with Open in Invoice Center link, rebuild banner, and Push button", async () => {
    let rebuilt = false;
    const inv = baseInvoice({ workChangedSinceDraft: true });
    mockInvoiceFetch(inv, (url, init) => {
      if (url.includes("/rebuild-from-work") && init?.method === "POST") {
        rebuilt = true;
        return new Response(JSON.stringify(baseInvoice({ workChangedSinceDraft: false })), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return null;
    });

    const loc = memoryLocation({ path: "/dashboard/tickets/tkt-1" });
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={queryClient}>
          <Router hook={loc.hook}>
            <TicketInvoiceGuidedCard ticketId="tkt-1" invoiceId="inv-1" />
          </Router>
        </QueryClientProvider>
      </I18nextProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("card-guided-invoice")).toBeTruthy();
    });
    expect(screen.getByText(/built from the work recorded on this ticket/i)).toBeTruthy();
    const openLink = screen.getByTestId("link-open-in-invoice-center");
    expect(openLink.getAttribute("href")).toContain("/dashboard/invoicing/invoices/inv-1?fromTicket=tkt-1");
    expect(screen.getByTestId("button-guided-push-qbo")).toBeTruthy();

    const rebuildBtn = screen.getByTestId("button-rebuild-from-work");
    fireEvent.click(rebuildBtn);
    await waitFor(() => expect(rebuilt).toBe(true));
  });

  it("renders Step 3 issued invoice with Send controls and Sent another way modal", async () => {
    let markedBody: any = null;
    const issued = baseInvoice({
      status: "issued",
      qboInvoiceId: "qbo-42",
      issuedAt: "2026-07-15T19:00:00.000Z",
      taxCents: 0,
      totalCents: 17000,
      deliveryState: "not_sent",
    });
    mockInvoiceFetch(issued, (url, init) => {
      if (url.includes("/mark-sent") && init?.method === "POST") {
        markedBody = JSON.parse(String(init.body));
        return new Response(
          JSON.stringify({
            ...issued,
            deliveryState: "sent",
            sentAt: "2026-07-15T19:05:00.000Z",
            markedSent: { method: markedBody.method, note: markedBody.note, at: "2026-07-15T19:05:00.000Z" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return null;
    });

    const loc = memoryLocation({ path: "/dashboard/tickets/tkt-1" });
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={queryClient}>
          <Router hook={loc.hook}>
            <TicketInvoiceGuidedCard ticketId="tkt-1" invoiceId="inv-1" />
          </Router>
        </QueryClientProvider>
      </I18nextProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("banner-qbo-pushed")).toBeTruthy();
    });
    expect(screen.getByTestId("button-guided-send-invoice")).toBeTruthy();
    expect(screen.getByTestId("button-guided-preview-email")).toBeTruthy();
    expect(screen.getByTestId("button-guided-send-test")).toBeTruthy();

    fireEvent.click(screen.getByTestId("button-sent-another-way"));
    await waitFor(() => {
      expect(screen.getByTestId("textarea-mark-sent-note")).toBeTruthy();
    });
    const confirmBtn = screen.getByTestId("button-confirm-mark-sent") as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);

    fireEvent.change(screen.getByTestId("textarea-mark-sent-note"), { target: { value: "Uploaded to Ariba #42" } });
    expect(confirmBtn.disabled).toBe(false);
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(markedBody).toEqual({ method: "ariba_or_portal", note: "Uploaded to Ariba #42" });
    });
  });

  it("shows Back to ticket link on InvoiceEditor when opened with ?fromTicket=", async () => {
    const inv = baseInvoice();
    mockInvoiceFetch(inv);

    const loc = memoryLocation({ path: "/dashboard/invoices/inv-1", searchPath: "fromTicket=tkt-99" });
    // Also set window.location.search for wouter's useSearch fallback if needed
    window.history.replaceState({}, "", "/dashboard/invoices/inv-1?fromTicket=tkt-99");

    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={queryClient}>
          <Router hook={loc.hook} searchHook={() => "fromTicket=tkt-99"}>
            <Route path="/dashboard/invoices/:id" component={InvoiceEditor} />
          </Router>
        </QueryClientProvider>
      </I18nextProvider>,
    );

    await waitFor(() => {
      const backLink = screen.getByTestId("link-back-to-ticket");
      expect(backLink.getAttribute("href")).toBe("/dashboard/tickets/tkt-99");
    });
  });
});
