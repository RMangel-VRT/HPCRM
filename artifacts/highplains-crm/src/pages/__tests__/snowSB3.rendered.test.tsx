// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { Route, Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const fx = vi.hoisted(() => ({
  user: {
    id: "u1",
    activeCompanyId: "c1",
    activeRole: "admin",
    activeTags: [] as string[],
    email: "randy@highplains.test",
  } as Record<string, unknown>,
  request: null as unknown as ReturnType<typeof vi.fn>,
}));

vi.mock("@/lib/queryClient", async (orig) => {
  const real = await orig<typeof import("@/lib/queryClient")>();
  fx.request = vi.fn();
  return { ...real, apiRequest: (...a: unknown[]) => (fx.request as unknown as (...x: unknown[]) => unknown)(...a) };
});
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: fx.user }) }));
vi.mock("@/hooks/use-breadcrumbs", () => ({ useSetBreadcrumbs: () => {} }));

import i18n from "@/i18n";
import { queryClient } from "@/lib/queryClient";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/toaster";
import SnowEventDetail from "@/pages/SnowEventDetail";
import { invoicePickerApi, pickerRows } from "@/lib/pickerSources";

const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { "Content-Type": "application/json" } });

let handlers: Record<string, unknown>;

beforeEach(async () => {
  queryClient.clear();
  fx.user.activeRole = "admin";
  fx.request.mockReset();
  fx.request.mockImplementation(async (m: string, u: string, b?: unknown) => {
    const clean = u.split("?")[0];
    const fullKey = `${m} ${u}`;
    const key = fullKey in handlers ? fullKey : `${m} ${clean}`;
    if (!(key in handlers)) throw new Error(`404: {"error":"NOT_MOCKED","key":"${key}"}`);
    const v = handlers[key];
    if (v instanceof Error) throw v;
    return json(typeof v === "function" ? await (v as (x: unknown, url: string) => unknown)(b, u) : v);
  });
  await i18n.changeLanguage("en");
});
afterEach(cleanup);

function mountStorm(id = "ev1") {
  const { hook } = memoryLocation({ path: `/dashboard/snow/${id}` });
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Router hook={hook}>
          <Route path="/dashboard/snow/:id" component={SnowEventDetail} />
          <Toaster />
        </Router>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

const baseEvent = (over: Record<string, unknown> = {}) => ({
  id: "ev1",
  companyId: "c1",
  eventName: "Dec 2 storm",
  snowRange: '2-4"',
  eventStartDateTime: "2026-12-02T11:30:00.000Z",
  eventEndDateTime: null,
  reportedTotalInches: "2.5",
  triggerInches: 2.5,
  timing: "overnight",
  entryMode: "log",
  seasonId: "s1",
  accumulationCheckEnabled: true,
  accumulationCheckCents: null,
  accumulationCheckScope: "unserviced",
  measurementNotes: null,
  eventNotes: null,
  status: "locked",
  billed: false,
  createdByUserId: "u1",
  createdAt: "2026-12-02T12:00:00.000Z",
  updatedAt: "2026-12-02T12:00:00.000Z",
  ...over,
});

const baseReview = (over: Record<string, unknown> = {}) => ({
  eventId: "ev1",
  stormDate: "2026-12-02",
  holiday: { isHoliday: false, name: null },
  accumulationCheck: { enabled: true, cents: 8500, scope: "unserviced", defaultCents: 8500, defaultDetail: "Checked" },
  customers: [
    {
      customerId: "cust-aspen",
      customerName: "Aspen Townhomes",
      termId: "t1",
      seasonLabel: "2027 snow",
      termStatus: "signed",
      billingBasis: "time_and_materials",
      serviced: true,
      teamSummary: "Our crew, 8 people",
      subtotalCents: 422000,
      lines: [
        {
          id: "l1", companyId: "c1", snowEventId: "ev1", customerId: "cust-aspen", termId: "t1",
          kind: "service", stopWorkId: "w1", stopId: "st1", method: "hand", rateKey: "rate_hand_shovel",
          description: "Hand shovel", detail: "8 people x 6 hours", quantity: "48.00", unit: "HR",
          rateCents: 7500, computedQuantity: "48.00", computedRateCents: 7500, edited: false,
          included: true, flags: [], sortOrder: 0, amountCents: 360000, invoiced: false,
        },
      ],
    },
  ],
  checks: [],
  summary: {
    includedTotalCents: 422000,
    servicedTotalCents: 422000,
    checksTotalCents: 0,
    includedChecksCount: 0,
    totalChecksCount: 0,
    invoiceableCustomerCount: 2,
    uninvoicedCustomerCount: 2,
    liveInvoiceCount: 0,
    billed: false,
    missingRateCount: 0,
    unparsedMinimumCount: 0,
    holidayApplied: false,
  },
  ...over,
});

const stormInvoiceRows = [
  {
    id: "inv-draft",
    number: "SN-1001",
    customerId: "cust-aspen",
    customerName: "Aspen Townhomes",
    amountCents: 422000,
    contractName: "Snow service – Dec 2, 2026",
    title: "Snow service – Dec 2, 2026",
    status: "draft",
    invoicePrefix: "SN",
    defaultTo: ["ap@aspen.test"],
    billingCustomerId: "cust-aspen",
    billingCustomerName: "Aspen Townhomes",
    sendMonthlyStatement: false,
    deliveryState: "not_sent",
    lastSentAt: null,
    blocked: null,
    lastError: null,
  },
  {
    id: "inv-issued",
    number: "SN-1002",
    customerId: "cust-college",
    customerName: "College Hills",
    amountCents: 7500,
    contractName: "Accumulation check – Dec 2, 2026",
    title: "Accumulation check – Dec 2, 2026",
    status: "issued",
    invoicePrefix: "SN",
    defaultTo: ["ap@college.test"],
    billingCustomerId: "cust-college",
    billingCustomerName: "College Hills",
    sendMonthlyStatement: false,
    deliveryState: "not_sent",
    lastSentAt: null,
    blocked: null,
    lastError: null,
  },
];

describe("SB3 — Storm invoice creation, Step 4 ReviewSend, Billed badge, admin defaults & SN picker", () => {
  it("creates snow invoices from Step 3, opens Step 4, pushes/sends only ticked rows, steps Preview Prev/Next, and supports Test to me & Sent another way", async () => {
    const pushed: string[] = [];
    const sent: string[] = [];
    const tested: string[] = [];
    const marked: Array<{ id: string; body: unknown }> = [];

    handlers = {
      "GET /api/snow/season": { season: { id: "s1", name: "Snow 26/27" }, seasons: [] },
      "GET /api/snow/billing-settings": {
        companyId: "c1", accumulationCheckCents: 8500, accumulationCheckDetail: "Checked", updatedById: null, updatedAt: null,
      },
      "GET /api/snow-events/ev1": baseEvent(),
      "GET /api/snow-events/ev1/billing": baseReview(),
      "GET /api/snow-events/ev1/run-sheets": { event: baseEvent(), teams: [], stops: [], unassigned: [] },
      "GET /api/snow-events/ev1/log": [],
      "POST /api/snow-events/ev1/invoices": { created: 2, appended: 0, invoiceIds: ["inv-draft", "inv-issued"] },
      "GET /api/snow-events/ev1/invoices": () => stormInvoiceRows,
      "POST /api/invoices/inv-draft/push": () => { pushed.push("inv-draft"); return { ok: true }; },
      "POST /api/invoices/inv-issued/send": () => { sent.push("inv-issued"); return { ok: true }; },
      "POST /api/invoices/inv-issued/send-test": () => { tested.push("inv-issued"); return { ok: true, number: "SN-1002", to: ["randy@highplains.test"] }; },
      "POST /api/invoices/inv-issued/mark-sent": (b: unknown) => { marked.push({ id: "inv-issued", body: b }); return { ok: true }; },
      "GET /api/invoices/inv-issued/send-preview": {
        subject: "Invoice SN-1002", preview: "Preview text", sender: "info@highplainsprop.com",
        attachment: { filename: "SN-1002.pdf" }, html: "<p>Hello</p>", history: [], blocked: null,
      },
    };

    mountStorm();

    // Wait for Step 3 button and click Create snow invoices (2)
    const createBtn = await screen.findByTestId("button-create-snow-invoices");
    expect(createBtn.textContent).toContain("Create snow invoices (2)");
    fireEvent.click(createBtn);

    // Switches to Step 4 and shows both draft and issued rows
    await screen.findByTestId("step-panel-invoice");
    await screen.findByTestId("row-send-inv-draft");
    await screen.findByTestId("row-send-inv-issued");

    // Push selected (1) pushes only the ticked draft row
    const pushBtn = screen.getByTestId("button-push-selected");
    expect(pushBtn.textContent).toContain("Push selected (1)");
    fireEvent.click(pushBtn);
    await waitFor(() => expect(pushed).toEqual(["inv-draft"]));

    // Per-row Test to me on issued row
    fireEvent.click(screen.getByTestId("button-row-test-inv-issued"));
    await waitFor(() => expect(tested).toEqual(["inv-issued"]));

    // Preview drawer steps Previous / Next
    fireEvent.click(screen.getByTestId("button-preview-inv-draft"));
    await screen.findByTestId("drawer-send-preview");
    expect(screen.getByTestId("text-preview-position").textContent).toBe("1 / 2");
    expect(screen.getByTestId("preview-draft-body")).toBeTruthy();
    fireEvent.click(screen.getByTestId("button-preview-next"));
    await waitFor(() => expect(screen.getByTestId("text-preview-position").textContent).toBe("2 / 2"));
    await screen.findByTestId("frame-preview");
    fireEvent.click(screen.getByTestId("button-preview-prev"));
    await waitFor(() => expect(screen.getByTestId("text-preview-position").textContent).toBe("1 / 2"));
    // Close drawer via Escape
    fireEvent.keyDown(document, { key: "Escape" });

    // Sent another way dialog on issued row
    fireEvent.click(screen.getByTestId("button-mark-sent-inv-issued"));
    await screen.findByTestId("dialog-sent-another-way");
    fireEvent.change(screen.getByTestId("textarea-mark-sent-note"), { target: { value: "Submitted via Ariba" } });
    fireEvent.click(screen.getByTestId("button-confirm-mark-sent"));
    await waitFor(() => expect(marked).toHaveLength(1));
    expect(marked[0].body).toMatchObject({ note: "Submitted via Ariba" });
  });

  it("shows derived Billed badge when event.billed is true and restricts Make this the default to admins", async () => {
    const patchBodies: unknown[] = [];
    handlers = {
      "GET /api/snow/season": { season: { id: "s1", name: "Snow 26/27" }, seasons: [] },
      "GET /api/snow/billing-settings": {
        companyId: "c1", accumulationCheckCents: 9000, accumulationCheckDetail: "Checked", updatedById: null, updatedAt: null,
      },
      "PATCH /api/snow/billing-settings": (b: unknown) => {
        patchBodies.push(b);
        return { companyId: "c1", accumulationCheckCents: 9500, accumulationCheckDetail: "Checked", updatedById: "u1", updatedAt: new Date().toISOString() };
      },
      "GET /api/snow-events/ev1": baseEvent({ status: "locked", billed: true }),
      "GET /api/snow-events/ev1/billing": baseReview({ summary: { ...baseReview().summary, billed: true } }),
      "GET /api/snow-events/ev1/run-sheets": { event: baseEvent({ billed: true }), teams: [], stops: [], unassigned: [] },
      "GET /api/snow-events/ev1/log": [],
    };

    const { unmount } = mountStorm();
    const badge = await screen.findByTestId("badge-event-status");
    expect(badge.textContent).toBe("Billed");

    // Go to Step 1 and verify admin sees Make this the default and default $90 loads from settings
    fireEvent.click(screen.getByTestId("step-tab-storm"));
    const feeInput = await screen.findByTestId("input-accumulation-check-fee") as HTMLInputElement;
    expect(feeInput.value).toBe("90");
    fireEvent.change(feeInput, { target: { value: "95" } });
    fireEvent.click(screen.getByTestId("button-make-check-default"));
    await waitFor(() => expect(patchBodies).toEqual([{ accumulationCheckCents: 9500 }]));
    unmount();

    // Non-admin (office) does not see Make this the default
    fx.user.activeRole = "office";
    mountStorm();
    await screen.findByTestId("badge-event-status");
    fireEvent.click(screen.getByTestId("step-tab-storm"));
    await screen.findByTestId("input-accumulation-check-fee");
    expect(screen.queryByTestId("button-make-check-default")).toBeNull();
  });

  it("includes Accumulation check in the SN invoice picker and maps it to a snow_services custom line", async () => {
    const requestedUrls: string[] = [];
    handlers = {
      "GET /api/invoices/picker/quick-items?kind=fee&prefix=SN": (_b: unknown, u: string) => {
        requestedUrls.push(u);
        return [
          {
            id: "__snow_accumulation_check",
            companyId: "c1",
            kind: "fee",
            label: "Accumulation check",
            defaultUnit: "EA",
            defaultRateCents: 7500,
            defaultDetail: "Storm near the trigger depth; property checked and measured, no service needed",
            umbrellaKey: "fees_surcharges",
            invoiceCategory: "snow_services",
            manualEntry: true,
            isActive: true,
            sortOrder: -1,
          },
        ];
      },
      "GET /api/invoices/picker/quick-items?kind=fee&prefix=PR": (_b: unknown, u: string) => {
        requestedUrls.push(u);
        return [];
      },
    };

    const snApi = invoicePickerApi("inv1", true, "SN");
    const prApi = invoicePickerApi("inv2", true, "PR");
    expect(snApi.cacheTag).toBe("invoice:SN");
    expect(prApi.cacheTag).toBe("invoice:PR");

    const snData = await snApi.fetch("fee", { search: "", category: "", brand: "" }, "c1");
    const snResult = pickerRows("fee", snData, { search: "", withFree: false }, (k) => k, "en");
    expect(snResult.rows).toHaveLength(1);
    expect(snResult.rows[0].title).toBe("Accumulation check");
    expect(snResult.rows[0].body).toMatchObject({
      lineType: "custom",
      name: "Accumulation check",
      unit: "EA",
      unitPriceCents: 7500,
      umbrellaKey: "snow_services",
    });

    const prData = await prApi.fetch("fee", { search: "", category: "", brand: "" }, "c1");
    const prResult = pickerRows("fee", prData, { search: "", withFree: false }, (k) => k, "en");
    expect(prResult.rows).toHaveLength(0);
    expect(requestedUrls).toEqual([
      "/api/invoices/picker/quick-items?kind=fee&prefix=SN",
      "/api/invoices/picker/quick-items?kind=fee&prefix=PR",
    ]);
  });
});
