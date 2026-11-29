// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const fx = vi.hoisted(() => ({
  user: { id: "u1", activeCompanyId: "c1", activeRole: "office", activeTags: [] as string[], isSuperAdminBool: false } as Record<string, unknown>,
  request: null as unknown as ReturnType<typeof vi.fn>,
}));
vi.mock("@/lib/queryClient", async (orig) => {
  const real = await orig<typeof import("@/lib/queryClient")>();
  fx.request = vi.fn();
  return { ...real, apiRequest: (...a: unknown[]) => (fx.request as unknown as (...x: unknown[]) => unknown)(...a) };
});
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: fx.user }) }));
vi.mock("@/hooks/use-breadcrumbs", () => ({ useSetBreadcrumbs: () => {} }));
vi.mock("@/pages/BillingPage", () => ({ default: () => <div data-testid="legacy-billing-page">legacy</div> }));
vi.mock("@/pages/QboCustomerReview", () => ({ default: () => <div data-testid="qbo-review-page">review</div> }));
vi.mock("@/components/BillingView", () => ({ default: () => <div data-testid="billing-view">waiting</div> }));
vi.mock("@/components/CustomerSearchInput", () => ({
  default: (p: { onSelect: (c: { id: string; name: string }) => void; testId?: string }) =>
    <button type="button" data-testid={p.testId} onClick={() => p.onSelect({ id: "cust2", name: "Aspen Ridge HOA" })}>pick</button>,
}));

import i18n from "@/i18n";
import { queryClient } from "@/lib/queryClient";
import { TooltipProvider } from "@/components/ui/tooltip";
import { InvoicingHub } from "./InvoicingHub";
import InvoiceEditorPage from "./InvoiceEditor";
import { invoiceErrorMessage, dollarsToCents, normalizeQty } from "@/lib/invoices";
import { mergeFeatureFlags, parseStoredFlags } from "./SettingsPage";
import { moveWithinGroup } from "@/components/invoices/InvoiceLinesCard";
import { invoiceOverdue } from "@/lib/invoicePayments";

const T = "2026-11-24T22:10:00.000Z";
const ready = { ready: true, problems: [], warnings: [] };
function line(id: string, over: Record<string, unknown> = {}) {
  return { id, companyId: "c1", invoiceId: "i1", displayOrder: 0, category: "landscape_labor", description: `Line ${id}`, quantity: "2.00", unit: "hr",
    rateCents: 8500, amountCents: 17000, sourceType: "manual", sourceId: null, sourceLabel: null, rateKey: null, termId: null, rateSource: null,
    resolvedRateCents: null, live: true, addedById: null, createdAt: T, updatedAt: T, ...over };
}
function inv(over: Record<string, unknown> = {}) {
  return { id: "i1", companyId: "c1", customerId: "cust1", invoicePrefix: "PR", invoiceSeq: 1001, revision: 0, kind: "standalone", periodMonth: null,
    title: "Replace 3 dead junipers", status: "draft", qboState: "not_pushed", deliveryState: "not_sent", paymentState: "unpaid", txnDate: null, dueDate: null,
    termsLabel: null, poNumber: null, memo: null, billToSnapshot: null, workLocationSnapshot: null, subtotalCents: 17000, workLocationLabel: null,
    workLocationDescription: null, laborDiscountKind: null, laborDiscountValue: null, laborDiscountLabel: null, totalDiscountKind: null, totalDiscountValue: null,
    totalDiscountLabel: null, laborDiscountCents: 0, totalDiscountCents: 0, preTaxTotalCents: 17000, taxCents: null, totalCents: null, balanceCents: null,
    qboInvoiceId: null, qboSyncToken: null, qboDocNumber: null, qboLastSyncedAt: null, supersedesInvoiceId: null, pdfObjectKey: null, sourceSummary: "Manual",
    createdById: null, issuedById: null, issuedAt: null, cancelledAt: null, cancelReason: null, createdAt: T, updatedAt: T,
    number: "PR-1001", customerName: "Northview Townhomes", lineCount: 1, unpricedCount: 0, pushReadiness: ready, lines: [line("l1")],
    propertyAddress: "410 Prairie Rd, Fort Collins", ...over };
}

type Handler = (method: string, url: string, body: unknown, opts: { headers?: Record<string, string> }) => unknown;
let handler: Handler;
const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { "Content-Type": "application/json" } });
function routes(map: Record<string, unknown | ((body: unknown) => unknown)>) {
  handler = (method, url, body) => {
    const key = `${method} ${url.split("?")[0]}`;
    if (!(key in map)) {
      if (key === "GET /api/invoices/payments/status" || key === "POST /api/invoices/payments/refresh") return { lastCheckedAt: null, running: false };
      throw new Error(`404: {"error":"NOT_MOCKED","key":"${key}"}`);
    }
    const v = map[key];
    if (v instanceof Error) throw v;
    return typeof v === "function" ? (v as (b: unknown) => unknown)(body) : v;
  };
}
beforeEach(async () => {
  queryClient.clear();
  fx.user = { id: "u1", activeCompanyId: "c1", activeRole: "office", activeTags: [], isSuperAdminBool: false };
  fx.request.mockReset();
  fx.request.mockImplementation(async (m: string, u: string, b: unknown, o: { headers?: Record<string, string> }) => json(await handler(m, u, b, o ?? {})));
  await i18n.changeLanguage("en");
});
afterEach(cleanup);

function mount(el: React.ReactNode, path: string) {
  const { hook } = memoryLocation({ path });
  return render(<QueryClientProvider client={queryClient}><TooltipProvider><Router hook={hook}>{el}</Router></TooltipProvider></QueryClientProvider>);
}
const sent = (method: string, url: string) => fx.request.mock.calls.filter((c) => c[0] === method && c[1] === url);

describe("IC6 payment and drift screens", () => {
  it("includes partial and externally voided invoices, mirrored totals and Colorado overdue dates", async () => {
    routes({
      "GET /api/invoices/feature": { enabled: true }, "GET /api/pending-invoices": [],
      "GET /api/invoices": [
        inv({ status: "issued", paymentState: "partial", balanceCents: 5000, totalCents: 19000, dueDate: "2020-01-01", txnDate: "2019-12-01", deliveryState: "sent", lastSentAt: T }),
        inv({ id: "voided", number: "PR-1002", status: "issued", paymentState: "voided_in_qbo", totalCents: 0, balanceCents: 0 }),
        inv({ id: "paid", number: "PR-1003", status: "issued", paymentState: "paid", paidAt: T }),
      ],
      "GET /api/invoices/payments/status": { lastCheckedAt: T, running: false },
      "POST /api/invoices/payments/refresh": { lastCheckedAt: T, running: false },
    });
    mount(<InvoicingHub view="in_quickbooks" />, "/dashboard/invoicing/in-quickbooks");
    expect((await screen.findByTestId("row-invoice-i1")).textContent).toContain("$190.00");
    expect(screen.getByTestId("text-invoice-due-i1").className).toContain("text-destructive");
    expect(screen.getByTestId("row-invoice-i1").textContent).toContain("Partly paid");
    expect(screen.getByTestId("row-invoice-voided").textContent).toContain("Voided in QuickBooks");
    expect(screen.queryByTestId("row-invoice-paid")).toBeNull();
    expect(screen.getByTestId("payment-check").textContent).toContain("Payments checked");
    expect(screen.getByTestId("status-invoice-sent-i1").textContent).toContain("Sent");
    fireEvent.click(screen.getByTestId("button-check-payments"));
    await waitFor(() => expect(sent("POST", "/api/invoices/payments/refresh").some(c => c[2].force === true)).toBe(true));
    expect(sent("POST", "/api/invoices/payments/refresh").every(c => c[3].headers["X-Company-Id"] === "c1")).toBe(true);
  });
  it("sorts Paid by first observed paid date, not invoice edit time", async () => {
    routes({
      "GET /api/invoices/feature": { enabled: true }, "GET /api/pending-invoices": [],
      "GET /api/invoices": [inv({ id: "older", status: "issued", paymentState: "paid", paidAt: "2026-10-01T12:00:00Z", updatedAt: "2026-11-25T12:00:00Z" }),
        inv({ id: "newer", status: "issued", paymentState: "paid", paidAt: T, updatedAt: "2026-11-01T12:00:00Z" })],
    });
    mount(<InvoicingHub view="paid" />, "/dashboard/invoicing/paid");
    await screen.findByTestId("row-invoice-newer");
    expect(screen.getAllByTestId(/^row-invoice-/).map(r => r.dataset.testid)).toEqual(["row-invoice-newer", "row-invoice-older"]);
  });
  it.each([["admin", true, true], ["office", true, false], ["field", false, false]] as const)(
    "shows safe drift actions to %s", async (role, repush, accept) => {
      fx.user.activeRole = role; fx.user.activeTags = ["billing"];
      let current = inv({ status: "issued", qboState: "drift", qboInvoiceId: "remote", paymentState: "partial", balanceCents: 5000 });
      routes({
        "GET /api/invoices/feature": { enabled: true }, "GET /api/pending-invoices": [], "GET /api/invoices/i1": () => current,
        "GET /api/invoices/i1/events": [],
        "POST /api/invoices/i1/repush": () => { current = { ...current, qboState: "reconciled" }; return current; },
        "POST /api/invoices/i1/acknowledge-drift": () => { current = { ...current, qboState: "reconciled" }; return current; },
      });
      mountEditor();
      // Params are provided by the same router helper as the other editor tests.
      await screen.findByTestId("page-invoice-editor");
      expect(screen.getByTestId("banner-qbo-drift").textContent).toContain("Changes made in QuickBooks are never copied back.");
      expect(screen.getByTestId("tile-payment-value").textContent).toBe("Partially paid ($50.00 left)");
      expect(!!screen.queryByTestId("button-repush")).toBe(repush);
      expect(!!screen.queryByTestId("button-accept-drift")).toBe(accept);
      if (accept) {
        fireEvent.click(screen.getByTestId("button-accept-drift"));
        const confirm = screen.getByTestId("button-accept-drift-confirm") as HTMLButtonElement;
        expect(confirm.disabled).toBe(true);
        fireEvent.change(screen.getByTestId("input-drift-note"), { target: { value: "Reviewed with bookkeeper" } });
        fireEvent.click(confirm);
        await waitFor(() => expect(screen.queryByTestId("banner-qbo-drift")).toBeNull());
        expect(sent("POST", "/api/invoices/i1/acknowledge-drift")[0][2]).toEqual({ note: "Reviewed with bookkeeper" });
      } else if (repush) {
        fireEvent.click(screen.getByTestId("button-repush"));
        expect(screen.getByTestId("confirm-repush").textContent).toContain("No new invoice is created.");
        fireEvent.click(screen.getByTestId("button-repush-confirm"));
        await waitFor(() => expect(screen.queryByTestId("banner-qbo-drift")).toBeNull());
        expect(sent("POST", "/api/invoices/i1/repush")[0][2]).toEqual({});
      }
    });
  it("uses the Colorado calendar at UTC midnight and never marks paid/void overdue", () => {
    const now = new Date("2026-11-26T02:00:00Z");
    expect(invoiceOverdue("2026-11-25", "partial", now)).toBe(false);
    expect(invoiceOverdue("2026-11-24", "partial", now)).toBe(true);
    expect(invoiceOverdue("2026-11-24", "paid", now)).toBe(false);
    expect(invoiceOverdue("2026-11-24", "voided_in_qbo", now)).toBe(false);
  });
});

describe("Invoicing hub", () => {
  it("flag off renders today's billing page and no rail", async () => {
    routes({ "GET /api/invoices/feature": { enabled: false } });
    mount(<InvoicingHub view="to_invoice" />, "/dashboard/invoicing");
    await screen.findByTestId("legacy-billing-page");
    await waitFor(() => expect(sent("GET", "/api/invoices/feature")).toHaveLength(1));
    expect(screen.queryByText("Drafts to finish")).toBeNull();
    expect(sent("GET", "/api/invoices/feature")[0][3].headers).toMatchObject({ "X-Company-Id": "c1" });
  });

  it("feature failure falls back to today's page", async () => {
    routes({ "GET /api/invoices/feature": new Error('500: {"error":"X"}') });
    mount(<InvoicingHub view="quickbooks_review" />, "/dashboard/invoicing/quickbooks-review");
    await screen.findByTestId("qbo-review-page");
    expect(screen.queryByTestId("section-rail-pills")).toBeNull();
  });

  it("flag on shows the rail, drafts to finish with status pills, BillingView underneath and the pending request carries the company", async () => {
    routes({
      "GET /api/invoices/feature": { enabled: true },
      "GET /api/invoices": [inv(), inv({ id: "i2", number: "SN-1002", invoicePrefix: "SN", title: "Plow lot", unpricedCount: 2, lineCount: 3,
        pushReadiness: { ready: false, problems: [{ code: "UNPRICED_LINE", lineIds: ["a", "b"] }], warnings: [] } })],
      "GET /api/pending-invoices": [{ id: "p1" }],
    });
    mount(<InvoicingHub view="to_invoice" />, "/dashboard/invoicing");
    await screen.findByText("PR-1001");
    expect(screen.getByTestId("section-drafts-to-finish")).toBeTruthy();
    expect(screen.getByTestId("billing-view")).toBeTruthy();
    expect(screen.getByTestId("status-invoice-i1").textContent).toBe("Ready to push");
    expect(screen.getByTestId("status-invoice-i2").textContent).toBe("Needs prices");
    expect(screen.getAllByText("Invoicing").length).toBeGreaterThan(0);
    await waitFor(() => expect(sent("GET", "/api/pending-invoices?scope=all&view=waiting")[0]?.[3].headers).toMatchObject({ "X-Company-Id": "c1" }));
  });

  it("Drafts lists newest first, shows unpriced in amber, filters by prefix and search", async () => {
    routes({
      "GET /api/invoices/feature": { enabled: true },
      "GET /api/invoices": [inv({ updatedAt: "2026-11-20T10:00:00.000Z" }),
        inv({ id: "i2", number: "SN-1002", invoicePrefix: "SN", customerName: "Aspen Ridge", title: "Plow lot", unpricedCount: 2, lineCount: 3, updatedAt: "2026-11-24T10:00:00.000Z" }),
        inv({ id: "i3", number: "PR-1003", status: "cancelled" })],
      "GET /api/pending-invoices": [],
    });
    mount(<InvoicingHub view="drafts" />, "/dashboard/invoicing/drafts");
    await screen.findByText("SN-1002");
    const rows = screen.getAllByTestId(/^row-invoice-/).map((r) => r.getAttribute("data-testid"));
    expect(rows).toEqual(["row-invoice-i2", "row-invoice-i1"]);
    expect(screen.getByTestId("text-invoice-lines-i2").textContent).toBe("3 · 2 unpriced");
    fireEvent.click(screen.getByTestId("filter-prefix-PR"));
    expect(screen.queryByText("SN-1002")).toBeNull();
    fireEvent.click(screen.getByTestId("filter-prefix-all"));
    fireEvent.change(screen.getByTestId("input-invoice-search"), { target: { value: "aspen" } });
    expect(screen.queryByText("PR-1001")).toBeNull();
    fireEvent.change(screen.getByTestId("input-invoice-search"), { target: { value: "zzz" } });
    expect(screen.getByTestId("empty-drafts").textContent).toContain("No drafts match");
  });

  it.each([["in_quickbooks", "empty-in-quickbooks", "Invoices appear here after they're pushed to QuickBooks."],
    ["paid", "empty-paid", "Paid invoices appear here once QuickBooks reports payment."]] as const)("%s empty state", async (view, id, text) => {
    routes({ "GET /api/invoices/feature": { enabled: true }, "GET /api/invoices": [inv()], "GET /api/pending-invoices": [] });
    mount(<InvoicingHub view={view} />, "/dashboard/invoicing/x");
    expect((await screen.findByTestId(id)).textContent).toBe(text);
  });

  it("new invoice dialog defaults to Project (PR), posts and keeps errors in the dialog", async () => {
    let fail = true;
    routes({ "GET /api/invoices/feature": { enabled: true }, "GET /api/invoices": [], "GET /api/pending-invoices": [],
      "POST /api/invoices": () => { if (fail) { fail = false; throw new Error('404: {"error":"CUSTOMER_NOT_FOUND"}'); } return inv({ id: "new1" }); } });
    mount(<InvoicingHub view="drafts" />, "/dashboard/invoicing/drafts");
    fireEvent.click(await screen.findByTestId("button-new-invoice"));
    const dlg = within(screen.getByTestId("dialog-new-invoice"));
    expect(dlg.getByTestId("toggle-invoice-type-PR").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(dlg.getByTestId("input-new-invoice-customer"));
    fireEvent.change(dlg.getByTestId("input-new-invoice-title"), { target: { value: "Remove storm-damaged ash limb" } });
    fireEvent.click(dlg.getByTestId("button-new-invoice-create"));
    expect((await dlg.findByTestId("text-new-invoice-error")).textContent).toBe("That customer couldn't be found.");
    fireEvent.click(dlg.getByTestId("button-new-invoice-create"));
    await waitFor(() => expect(screen.queryByTestId("dialog-new-invoice")).toBeNull());
    expect(sent("POST", "/api/invoices")[1][2]).toEqual({ customerId: "cust2", prefix: "PR", kind: "standalone", title: "Remove storm-damaged ash limb" });
  });
});

function editorRoutes(extra: Record<string, unknown> = {}, detail = inv()) {
  routes({ "GET /api/invoices/feature": { enabled: true }, "GET /api/invoices": [detail], "GET /api/pending-invoices": [],
    "GET /api/invoices/i1": detail, "GET /api/invoices/i1/events": [{ id: "e1", companyId: "c1", invoiceId: "i1", revision: 0, kind: "created", detail: null, actorId: null, createdAt: T }],
    ...extra });
}
const openEditor = () => mount(<InvoiceEditorPage />, "/dashboard/invoicing/invoices/i1");
// The page reads its id from the route; render it under a matching Route.
import { Route } from "wouter";
function mountEditor() {
  const { hook } = memoryLocation({ path: "/dashboard/invoicing/invoices/i1" });
  return render(<QueryClientProvider client={queryClient}><TooltipProvider><Router hook={hook}>
    <Route path="/dashboard/invoicing/invoices/:id" component={InvoiceEditorPage} /></Router></TooltipProvider></QueryClientProvider>);
}
void openEditor;

describe("Draft editor", () => {
  it("IC7: monthly contract-month lines edit and delete like manual lines on a draft", async () => {
    const l = line("m1", { category: "grounds_contract", description: "Contract — December 2026", quantity: "1.00", unit: "month", rateCents: 125000,
      amountCents: 125000, sourceType: "term_billing_month", sourceId: "bm1", sourceLabel: "2026" });
    editorRoutes({}, inv({ invoicePrefix: "MA", number: "MA-1047", kind: "monthly", lines: [l] }));
    mountEditor();
    const desc = await screen.findByTestId("input-line-description-m1");
    expect(desc.hasAttribute("disabled")).toBe(false);
    expect(screen.getByTestId("select-line-category-m1").hasAttribute("disabled")).toBe(false);
    expect(screen.getByTestId("button-line-delete-m1")).toBeTruthy();
    expect(screen.getByTestId("chip-line-source-m1").textContent).toBe("2026");
  });
  it("renders header, saves the title and details on blur, and activity in plain words", async () => {
    editorRoutes({ "PATCH /api/invoices/i1": (b: Record<string, unknown>) => inv({ ...b }) });
    mountEditor();
    expect((await screen.findByTestId("text-invoice-number")).textContent).toBe("PR-1001");
    expect(screen.getByTestId("text-invoice-type").textContent).toBe("Project invoice");
    // IC3: a ready draft with an idle queue can push.
    expect(screen.getByTestId("button-push-qbo").hasAttribute("disabled")).toBe(false);
    fireEvent.change(screen.getByTestId("input-invoice-title"), { target: { value: "Replace junipers" } });
    fireEvent.blur(screen.getByTestId("input-invoice-title"));
    await waitFor(() => expect(sent("PATCH", "/api/invoices/i1")[0][2]).toEqual({ title: "Replace junipers" }));
    fireEvent.change(screen.getByTestId("input-po-number"), { target: { value: " PO-77 " } });
    fireEvent.blur(screen.getByTestId("input-po-number"));
    await waitFor(() => expect(sent("PATCH", "/api/invoices/i1")[1][2]).toEqual({ poNumber: "PO-77" }));
    await waitFor(() => expect(screen.getByTestId("text-details-save-state").textContent).toBe("Saved"));
    expect(screen.getByTestId("input-work-location-label").getAttribute("placeholder")).toBe("410 Prairie Rd, Fort Collins");
    expect(await screen.findByText("Draft created")).toBeTruthy();
    expect(sent("PATCH", "/api/invoices/i1")[0][3].headers).toMatchObject({ "X-Company-Id": "c1" });
  });

  it("limits categories to the prefix and sends exact qty and rate", async () => {
    editorRoutes({ "PATCH /api/invoices/i1/lines/l1": (b: Record<string, unknown>) => inv({ lines: [line("l1", b)] }) });
    mountEditor();
    const select = await screen.findByTestId("select-line-category-l1") as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(["plants", "landscape_materials", "irrigation_materials", "landscape_labor", "irrigation_labor", "fees_surcharges"]);
    fireEvent.focus(screen.getByTestId("input-line-qty-l1"));
    fireEvent.change(screen.getByTestId("input-line-qty-l1"), { target: { value: "2.25" } });
    fireEvent.blur(screen.getByTestId("input-line-qty-l1"));
    await waitFor(() => expect(sent("PATCH", "/api/invoices/i1/lines/l1")[0][2]).toEqual({ quantity: "2.25" }));
    fireEvent.change(screen.getByTestId("input-line-rate-l1"), { target: { value: "$92.10" } });
    fireEvent.blur(screen.getByTestId("input-line-rate-l1"));
    await waitFor(() => expect(sent("PATCH", "/api/invoices/i1/lines/l1")[1][2]).toEqual({ rateCents: 9210 }));
    fireEvent.change(screen.getByTestId("input-line-rate-l1"), { target: { value: "9.999" } });
    fireEvent.blur(screen.getByTestId("input-line-rate-l1"));
    expect(screen.getByTestId("input-line-rate-l1").getAttribute("aria-invalid")).toBe("true");
    expect(sent("PATCH", "/api/invoices/i1/lines/l1")).toHaveLength(2);
  });

  it("MA invoices only offer contract categories and hide Add labor", async () => {
    editorRoutes({}, inv({ invoicePrefix: "MA", number: "MA-1001", lines: [line("l1", { category: "grounds_contract" })] }));
    mountEditor();
    const select = await screen.findByTestId("select-line-category-l1") as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(["grounds_contract", "chemical_contract", "fees_surcharges"]);
    expect(screen.queryByTestId("button-add-labor")).toBeNull();
  });

  it("Add labor menu lists contract and card rates, posts rateKey alone, shows provenance and reset", async () => {
    const added = line("l2", { rateKey: "landscape_hourly", rateSource: "contract", rateCents: 8500, resolvedRateCents: 8500, quantity: null, amountCents: null, description: "Landscape labor" });
    editorRoutes({
      "GET /api/invoices/i1/labor-rates": { items: [
        { rateKey: "landscape_hourly", label: "Landscape labor", unit: "hr", priceText: null, cardRateCents: 7500, cardPriceText: null, contractRateCents: 8500, contractPriceText: null, rateCents: 8500, source: "contract", line: "landscape" },
        { rateKey: "irrigation_hourly", label: "Irrigation tech", unit: "hr", priceText: null, cardRateCents: 9500, cardPriceText: null, contractRateCents: null, contractPriceText: null, rateCents: 9500, source: "rate_card", line: "irrigation" },
      ], governingContexts: [{ line: "landscape", termId: "t1", seasonLabel: "2026 season" }] },
      "POST /api/invoices/i1/lines": () => inv({ lines: [line("l1"), added] }),
      "PATCH /api/invoices/i1/lines/l2": (b: Record<string, unknown>) => inv({ lines: [line("l1"), { ...added, ...b }] }),
    });
    mountEditor();
    const trigger = await screen.findByTestId("button-add-labor");
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    const menu = within(await screen.findByTestId("menu-add-labor"));
    expect(menu.getByText("Rates for Northview Townhomes")).toBeTruthy();
    expect(await menu.findByText("Contract · 2026 season")).toBeTruthy();
    expect(menu.getByText("Standard rate card (no contract rate)")).toBeTruthy();
    fireEvent.click(menu.getByTestId("item-labor-rate-landscape_hourly"));
    await waitFor(() => expect(sent("POST", "/api/invoices/i1/lines")[0][2]).toEqual({ rateKey: "landscape_hourly" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("input-line-qty-l2")));
    expect(screen.getByTestId("text-rate-source-l2").textContent).toBe("Contract rate");
    expect(screen.getByTestId("row-line-l2").getAttribute("data-unpriced")).toBe("true");
    expect(screen.getByTestId("text-line-amount-l2").textContent).toBe("needs price");
    fireEvent.change(screen.getByTestId("input-line-rate-l2"), { target: { value: "90" } });
    fireEvent.blur(screen.getByTestId("input-line-rate-l2"));
    expect((await screen.findByTestId("text-rate-differs-l2")).textContent).toContain("Contract $85.00");
    fireEvent.click(screen.getByTestId("button-rate-reset-l2"));
    await waitFor(() => expect(sent("PATCH", "/api/invoices/i1/lines/l2")[1][2]).toEqual({ rateCents: 8500 }));
    expect((await screen.findByTestId("text-rate-source-l2")).textContent).toBe("Contract rate");
  });

  it("adds, edits and removes discounts with server totals", async () => {
    let state = inv();
    editorRoutes({ "PATCH /api/invoices/i1": (b: Record<string, unknown>) => {
      if ("laborDiscount" in b) state = b.laborDiscount ? inv({ laborDiscountKind: "percent", laborDiscountValue: 1000, laborDiscountCents: 1700, preTaxTotalCents: 15300 }) : inv();
      return state;
    } });
    mountEditor();
    fireEvent.click(await screen.findByTestId("button-add-discount-labor"));
    const form = within(screen.getByTestId("form-discount-labor"));
    expect(form.getByLabelText("Name on the invoice (optional)")).toBeTruthy();
    fireEvent.change(form.getByLabelText("Discount percent"), { target: { value: "10" } });
    fireEvent.click(form.getByTestId("button-discount-labor-save"));
    await waitFor(() => expect(sent("PATCH", "/api/invoices/i1")[0][2]).toEqual({ laborDiscount: { kind: "percent", value: "10", label: null } }));
    expect((await screen.findByTestId("text-discount-labor-amount")).textContent).toBe("−$17.00");
    expect(screen.getByTestId("text-invoice-pretax").textContent).toBe("$153.00");
    fireEvent.click(screen.getByTestId("button-edit-discount-labor"));
    expect((screen.getByLabelText("Discount percent") as HTMLInputElement).value).toBe("10");
    fireEvent.click(screen.getByTestId("button-discount-labor-cancel"));
    fireEvent.click(screen.getByTestId("button-remove-discount-labor"));
    await waitFor(() => expect(sent("PATCH", "/api/invoices/i1")[1][2]).toEqual({ laborDiscount: null }));
    await waitFor(() => expect(screen.getByTestId("text-invoice-pretax").textContent).toBe("$170.00"));
  });

  it("maps readiness problems and warnings", async () => {
    editorRoutes({}, inv({ lines: [line("l1", { amountCents: null, rateCents: null })], pushReadiness: { ready: false,
      problems: [{ code: "UNPRICED_LINE", lineIds: ["l1"] }, { code: "CUSTOMER_NOT_LINKED" }, { code: "ZERO_TOTAL" }],
      warnings: [{ code: "RATE_DIFFERS_FROM_CONTRACT", lineIds: ["l1", "l2"] }, { code: "LABOR_DISCOUNT_NO_LABOR_LINES" }, { code: "DISCOUNT_CAPPED" }] } }));
    mountEditor();
    const card = within(await screen.findByTestId("card-readiness"));
    expect(card.getByTestId("readiness-NO_LINES").getAttribute("data-ok")).toBe("true");
    expect(card.getByTestId("button-readiness-unpriced").textContent).toBe("1 line needs a price");
    expect(card.getByTestId("link-readiness-qbo-customer").getAttribute("href")).toBe("/dashboard/settings/qbo-customers");
    expect(card.getByText("Total is $0")).toBeTruthy();
    expect(card.getByText("2 labor rates differ from the contract")).toBeTruthy();
    expect(card.getByText("Labor discount has no labor lines")).toBeTruthy();
    expect(card.getByText("A discount was reduced to the amount it applies to")).toBeTruthy();
    fireEvent.click(card.getByTestId("button-readiness-unpriced"));
  });

  it("reorders with the full id list and deletes after confirm", async () => {
    const d = inv({ lines: [line("a", { displayOrder: 0 }), line("b", { displayOrder: 1 }), line("m", { displayOrder: 2, category: "plants" })] });
    editorRoutes({ "POST /api/invoices/i1/lines/reorder": d, "DELETE /api/invoices/i1/lines/b": inv() }, d);
    mountEditor();
    fireEvent.click(await screen.findByTestId("button-line-down-a"));
    await waitFor(() => expect(sent("POST", "/api/invoices/i1/lines/reorder")[0][2]).toEqual({ lineIds: ["b", "a", "m"] }));
    expect(screen.getByTestId("button-line-down-b").hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByTestId("button-line-delete-b"));
    expect(sent("DELETE", "/api/invoices/i1/lines/b")).toHaveLength(0);
    fireEvent.click(await screen.findByTestId("button-delete-line-confirm"));
    await waitFor(() => expect(sent("DELETE", "/api/invoices/i1/lines/b")).toHaveLength(1));
  });

  it("cancel requires a reason, then the page is read-only", async () => {
    editorRoutes({ "POST /api/invoices/i1/cancel": inv({ status: "cancelled", cancelReason: "Duplicate" }) });
    mountEditor();
    fireEvent.click(await screen.findByTestId("button-cancel-draft"));
    fireEvent.click(screen.getByTestId("button-cancel-draft-confirm"));
    expect(screen.getByTestId("text-cancel-reason-required")).toBeTruthy();
    expect(within(screen.getByRole("dialog")).getByText(/The number PR-1001 stays used/)).toBeTruthy();
    fireEvent.change(screen.getByTestId("input-cancel-reason"), { target: { value: "Duplicate" } });
    fireEvent.click(screen.getByTestId("button-cancel-draft-confirm"));
    expect((await screen.findByTestId("banner-cancelled")).textContent).toContain("Cancelled · Duplicate");
    expect(screen.queryByTestId("input-invoice-title")).toBeNull();
    expect(screen.queryByTestId("button-add-line")).toBeNull();
    expect((screen.getByTestId("input-line-qty-l1") as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByTestId("button-preview-pdf").hasAttribute("disabled")).toBe(true);
  });

  it("In QuickBooks lists issued non-paid invoices including partial and remotely voided", async () => {
    routes({ "GET /api/invoices/feature": { enabled: true }, "GET /api/pending-invoices": [], "GET /api/invoices": [
      inv({ id: "a", number: "PR-2001", status: "issued", paymentState: "unpaid" }),
      inv({ id: "b", number: "PR-2002", status: "issued", paymentState: "partial" }),
      inv({ id: "c", number: "PR-2003", status: "issued", paymentState: "voided_in_qbo" }),
      inv({ id: "d", number: "PR-2004", status: "issued", paymentState: "paid" })] });
    mount(<InvoicingHub view="in_quickbooks" />, "/dashboard/invoicing/in-quickbooks");
    await screen.findByText("PR-2001");
    expect(screen.getByText("PR-2002")).toBeTruthy();
    expect(screen.getByText("PR-2003")).toBeTruthy();
    expect(screen.queryByText("PR-2004")).toBeNull();
  });

  it("a disabled answer from any invoice call flips the cached flag off", async () => {
    editorRoutes({ "PATCH /api/invoices/i1/lines/l1": new Error('403: {"error":"INVOICE_CENTER_DISABLED"}') });
    mountEditor();
    fireEvent.change(await screen.findByTestId("input-line-unit-l1"), { target: { value: "day" } });
    fireEvent.blur(screen.getByTestId("input-line-unit-l1"));
    await waitFor(() => expect(screen.queryByTestId("page-invoice-editor")).toBeNull());
  });

  it("serializes mutations so an earlier slow response cannot overwrite a newer detail", async () => {
    let releaseFirst!: () => void;
    const first = new Promise<void>((r) => { releaseFirst = r; });
    editorRoutes({ "PATCH /api/invoices/i1/lines/l1": async (b: Record<string, unknown>) => {
      if (b.quantity === "3") await first;
      return inv({ lines: [line("l1", { ...b, updatedAt: b.quantity === "3" ? "2026-11-24T22:11:00.000Z" : "2026-11-24T22:12:00.000Z" })] });
    } });
    mountEditor();
    fireEvent.change(await screen.findByTestId("input-line-qty-l1"), { target: { value: "3" } });
    fireEvent.blur(screen.getByTestId("input-line-qty-l1"));
    fireEvent.change(screen.getByTestId("input-line-unit-l1"), { target: { value: "day" } });
    fireEvent.blur(screen.getByTestId("input-line-unit-l1"));
    await waitFor(() => expect(sent("PATCH", "/api/invoices/i1/lines/l1")).toHaveLength(1));
    await act(async () => { releaseFirst(); });
    await waitFor(() => expect(sent("PATCH", "/api/invoices/i1/lines/l1")).toHaveLength(2));
    await waitFor(() => expect((screen.getByTestId("input-line-unit-l1") as HTMLInputElement).value).toBe("day"));
  });

  it("drops a late mutation response after a company switch", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    editorRoutes({ "PATCH /api/invoices/i1": async () => { await gate; return inv({ title: "Late title" }); } });
    const view = mountEditor();
    fireEvent.change(await screen.findByTestId("input-invoice-title"), { target: { value: "Late title" } });
    fireEvent.blur(screen.getByTestId("input-invoice-title"));
    await waitFor(() => expect(sent("PATCH", "/api/invoices/i1")).toHaveLength(1));
    fx.user = { ...fx.user, activeCompanyId: "c2" };
    editorRoutes({}, inv({ companyId: "c2", title: "Other company" }));
    view.rerender(<QueryClientProvider client={queryClient}><TooltipProvider><Router hook={memoryLocation({ path: "/dashboard/invoicing/invoices/i1" }).hook}>
      <Route path="/dashboard/invoicing/invoices/:id" component={InvoiceEditorPage} /></Router></TooltipProvider></QueryClientProvider>);
    await act(async () => { release(); });
    expect(queryClient.getQueryData(["/api/invoices", "c1", "u1", "detail", "i1"])).toMatchObject({ title: "Replace 3 dead junipers" });
  });

  it("feature disabled on load sends the user back to the hub", async () => {
    routes({ "GET /api/invoices/feature": { enabled: false } });
    const { hook, history } = memoryLocation({ path: "/dashboard/invoicing/invoices/i1", record: true });
    render(<QueryClientProvider client={queryClient}><TooltipProvider><Router hook={hook}>
      <Route path="/dashboard/invoicing/invoices/:id" component={InvoiceEditorPage} /></Router></TooltipProvider></QueryClientProvider>);
    await waitFor(() => expect(history.at(-1)).toBe("/dashboard/invoicing"));
  });
});

describe("IC3 QuickBooks push, issued view and void", () => {
  const issued = (over: Record<string, unknown> = {}) => inv({ status: "issued", qboState: "reconciled", taxCents: 1241, totalCents: 18241, balanceCents: 18241,
    dueDate: "2026-12-24", pdfObjectKey: "invoices/PR-1001/r0.pdf", issuedAt: T, qboLastSyncedAt: T, ...over });

  it("push is disabled with blockers, lists QuickBooks blockers with exact wording and the items link", async () => {
    editorRoutes({}, inv({ pushReadiness: { ready: false, problems: [
      { code: "CATEGORY_NOT_LINKED", categories: ["plants"] }, { code: "QBO_WRITE_OFF" }], warnings: [{ code: "NO_BILLING_EMAIL" }] } }));
    mountEditor();
    expect((await screen.findByTestId("button-push-qbo")).hasAttribute("disabled")).toBe(true);
    const link = screen.getByTestId("link-readiness-category-plants");
    expect(link.textContent).toBe("Plants isn't linked to a QuickBooks item");
    expect(link.getAttribute("href")).toBe("/dashboard/estimates/settings/quickbooks");
    expect(screen.getByTestId("readiness-QBO_WRITE_OFF").textContent).toBe("QuickBooks writing is turned off in Settings");
    expect(screen.getByTestId("readiness-NO_BILLING_EMAIL").textContent).toBe("No billing email on the QuickBooks customer — sending will be blocked");
  });

  it("confirm dialog requires warning acknowledgement and posts acknowledgeWarnings", async () => {
    editorRoutes({ "POST /api/invoices/i1/push": () => issued() }, inv({ pushReadiness: { ready: true, problems: [], warnings: [{ code: "NO_BILLING_EMAIL" }] } }));
    mountEditor();
    fireEvent.click(await screen.findByTestId("button-push-qbo"));
    const dlg = within(screen.getByTestId("dialog-push-qbo"));
    expect(dlg.getByTestId("push-warning-NO_BILLING_EMAIL")).toBeTruthy();
    expect(dlg.getByTestId("button-push-confirm").hasAttribute("disabled")).toBe(true);
    fireEvent.click(dlg.getByTestId("checkbox-push-ack"));
    fireEvent.click(dlg.getByTestId("button-push-confirm"));
    await screen.findByTestId("issued-tiles");
    expect(sent("POST", "/api/invoices/i1/push")[0][2]).toEqual({ acknowledgeWarnings: true });
    expect(sent("POST", "/api/invoices/i1/push")[0][3].headers).toMatchObject({ "X-Company-Id": "c1" });
    expect(screen.getByTestId("tile-qbo-value").textContent).toBe("Totals match");
    expect(screen.getByTestId("tile-payment-value").textContent).toBe("Unpaid");
    expect(screen.getByTestId("tile-payment").textContent).toContain("$182.41");
    expect(screen.getByTestId("tile-sent-value").textContent).toBe("Not sent");
    expect(screen.queryByTestId("button-push-qbo")).toBeNull();
    expect(screen.queryByTestId("button-void-invoice")).toBeNull();
  });

  it("push failure shows a safe message, keeps the draft and refetches readiness", async () => {
    let gets = 0;
    editorRoutes({ "GET /api/invoices/i1": () => { gets++; return inv(gets > 1 ? { lastPushError: { code: "DOC_NUMBER_IN_USE", message: "x" } } : {}); },
      "POST /api/invoices/i1/push": new Error('409: {"error":"DOC_NUMBER_IN_USE"}') });
    mountEditor();
    fireEvent.click(await screen.findByTestId("button-push-qbo"));
    fireEvent.click(within(screen.getByTestId("dialog-push-qbo")).getByTestId("button-push-confirm"));
    expect((await screen.findByTestId("text-push-error")).textContent).toContain("already has a different invoice");
    expect(gets).toBeGreaterThan(1);
    expect(sent("POST", "/api/invoices/i1/push")[0][2]).toEqual({ acknowledgeWarnings: false });
    expect(screen.getByTestId("dialog-push-qbo")).toBeTruthy();
    expect(screen.getByTestId("input-invoice-title")).toBeTruthy();
  });

  it.each([
    ["QBO_OUTCOME_UNKNOWN", "another invoice won't be created"],
    ["PUSH_RECOVERY_REQUIRED", "before making other changes"],
  ])("recovery error %s shows safe translated text, never the raw message", async (code, text) => {
    let gets = 0;
    editorRoutes({ "GET /api/invoices/i1": () => { gets++; return inv(gets > 1 ? { lastPushError: { code, message: "raw secret detail" } } : {}); },
      "POST /api/invoices/i1/push": new Error(`409: {"error":"${code}","message":"raw secret detail"}`) });
    mountEditor();
    fireEvent.click(await screen.findByTestId("button-push-qbo"));
    fireEvent.click(within(screen.getByTestId("dialog-push-qbo")).getByTestId("button-push-confirm"));
    expect((await screen.findByTestId("text-push-error")).textContent).toContain(text);
    expect(document.body.textContent).not.toContain("raw secret detail");
  });

  it("void/PDF errors never claim the invoice is still a draft", () => {
    const t = (k: string, o?: Record<string, unknown>) => i18n.t(k, o) as string;
    expect(invoiceErrorMessage(new Error('403: {"error":"ADMIN_REQUIRED"}'), t)).toBe("Only an admin can do this.");
    expect(invoiceErrorMessage(new Error('404: {"error":"ISSUED_PDF_NOT_FOUND"}'), t)).toContain("Make PDF");
    for (const c of ["QBO_ERROR", "QBO_STALE_OBJECT", "QBO_REQUEST_FAILED", "UNKNOWN_X"]) {
      expect(invoiceErrorMessage(new Error(`502: {"error":"${c}"}`), t)).not.toMatch(/draft/i);
    }
  });

  it("mismatch shows both figures; missing PDF offers Make PDF", async () => {
    editorRoutes({ "POST /api/invoices/i1/pdf/issued": () => issued({ qboState: "mismatch", totalCents: 18341 }) },
      issued({ qboState: "mismatch", totalCents: 18341, pdfObjectKey: null }));
    mountEditor();
    expect((await screen.findByTestId("tile-qbo-value")).textContent).toBe("Mismatch");
    expect(screen.getByTestId("tile-qbo").textContent).toContain("$170.00");
    expect(screen.getByTestId("tile-qbo").textContent).toContain("$171.00");
    expect(screen.getByTestId("banner-qbo-mismatch")).toBeTruthy();
    fireEvent.click(screen.getByTestId("button-make-pdf"));
    await screen.findByTestId("button-issued-pdf");
    expect(sent("POST", "/api/invoices/i1/pdf/issued")).toHaveLength(1);
  });

  it("admin voids with a required reason", async () => {
    fx.user = { ...fx.user, activeRole: "admin" };
    editorRoutes({ "POST /api/invoices/i1/void": () => issued({ status: "void" }) }, issued());
    mountEditor();
    fireEvent.click(await screen.findByTestId("button-void-invoice"));
    fireEvent.click(screen.getByTestId("button-void-confirm"));
    expect(screen.getByTestId("text-void-reason-required")).toBeTruthy();
    fireEvent.change(screen.getByTestId("input-void-reason"), { target: { value: "Duplicate" } });
    fireEvent.click(screen.getByTestId("button-void-confirm"));
    await screen.findByTestId("banner-void");
    expect(sent("POST", "/api/invoices/i1/void")[0][2]).toEqual({ reason: "Duplicate" });
  });

  it("In QuickBooks shows QuickBooks state and balance", async () => {
    routes({ "GET /api/invoices/feature": { enabled: true }, "GET /api/pending-invoices": [], "GET /api/invoices": [issued({ balanceCents: 9050 })] });
    mount(<InvoicingHub view="in_quickbooks" />, "/dashboard/invoicing/in-quickbooks");
    expect((await screen.findByTestId("text-invoice-balance-i1")).textContent).toBe("$90.50");
    expect(screen.getByTestId("status-invoice-qbo-i1").textContent).toBe("Totals match");
  });

  it("every new key has a Spanish translation", async () => {
    await i18n.changeLanguage("es");
    expect(i18n.t("invoiceCenter.ready.CATEGORY_NOT_LINKED", { category: "Plantas" })).toContain("Plantas");
    expect(i18n.t("invoiceCenter.void.confirm")).toBe("Anular factura");
    await i18n.changeLanguage("en");
  });
});

describe("helpers and translations", () => {
  const t = (k: string, o?: Record<string, unknown>) => i18n.t(k, o) as string;
  it("plain-English errors", () => {
    expect(invoiceErrorMessage(new Error('409: {"error":"INVOICE_NOT_DRAFT"}'), t)).toBe("This invoice is no longer a draft. Reload to see it.");
    expect(invoiceErrorMessage(new Error('409: {"error":"PREFIX_CATEGORY_MISMATCH"}'), t, "SN")).toBe("That category doesn't go on a snow invoice.");
    expect(invoiceErrorMessage(new Error('409: {"error":"CUSTOMER_CHANGE_REQUIRES_EMPTY_INVOICE"}'), t)).toBe("Remove every line before changing the customer.");
    expect(invoiceErrorMessage(new Error('422: {"error":"AMOUNT_OUT_OF_RANGE"}'), t)).toBe("Amount too large.");
    expect(invoiceErrorMessage(new Error('404: {"error":"RATE_NOT_FOUND"}'), t)).toContain("rate");
  });
  it("exact money and quantity parsing", () => {
    expect(dollarsToCents("$1,234.5")).toBe(123450);
    expect(dollarsToCents("0.07")).toBe(7);
    expect(dollarsToCents("")).toBeNull();
    expect(dollarsToCents("1.234")).toBeUndefined();
    expect(normalizeQty("2.25")).toBe("2.25");
    expect(normalizeQty("0")).toBeUndefined();
  });
  it("moves only within a category group", () => {
    const ls = [line("a"), line("b", { displayOrder: 1 }), line("m", { displayOrder: 2, category: "plants" })] as never;
    expect(moveWithinGroup(ls, "b", 1)).toBeNull();
    expect(moveWithinGroup(ls, "b", -1)).toEqual(["b", "a", "m"]);
  });
  it("settings save keeps flags it does not show", () => {
    expect(mergeFeatureFlags('{"tickets_v2":true,"someFutureFlag":true}', { tickets_v2: false, invoiceCenter: true }))
      .toEqual({ tickets_v2: false, someFutureFlag: true, invoiceCenter: true });
    expect(parseStoredFlags("[1]")).toEqual({});
    expect(parseStoredFlags("not json")).toEqual({});
  });
  it("every invoiceCenter key exists in Spanish", () => {
    const flat = (o: Record<string, unknown>, p = ""): string[] => Object.entries(o).flatMap(([k, v]) => v && typeof v === "object" ? flat(v as Record<string, unknown>, `${p}${k}.`) : [`${p}${k}`]);
    const en = flat(i18n.getResourceBundle("en", "translation").invoiceCenter);
    const es = flat(i18n.getResourceBundle("es", "translation").invoiceCenter);
    expect(es.sort()).toEqual(en.sort());
  });
  it("renders the drafts screen in Spanish", async () => {
    await i18n.changeLanguage("es");
    routes({ "GET /api/invoices/feature": { enabled: true }, "GET /api/invoices": [], "GET /api/pending-invoices": [] });
    mount(<InvoicingHub view="drafts" />, "/dashboard/invoicing/drafts");
    expect((await screen.findByTestId("empty-drafts")).textContent).toBe("Aún no hay borradores. Empiece uno con Nueva factura.");
    expect(screen.getByTestId("button-new-invoice").textContent).toBe("Nueva factura");
  });
});

describe("IC5 send invoices", () => {
  const issued = (over: Record<string, unknown> = {}) => inv({ status: "issued", qboState: "reconciled", taxCents: 1241, totalCents: 18241, balanceCents: 18241,
    dueDate: "2026-12-24", pdfObjectKey: "invoices/PR-1001/r0.pdf", issuedAt: T, qboLastSyncedAt: T, ...over });
  const pv = (over: Record<string, unknown> = {}) => ({ subject: "Invoice PR-1001 – Northview", html: "<p>Hello</p>", text: "Hello",
    defaultTo: ["ap@northview.com", "board@northview.com"], sender: "info@highplainsprop.com",
    attachment: { filename: "PR-1001 – Replace 3 dead junipers.pdf", size: 48213 }, history: [], blocked: null, ...over });
  const openDialog = async () => { fireEvent.click(await screen.findByTestId("button-send-invoice")); return within(await screen.findByTestId("dialog-send-invoice")); };

  it("shows chips, help, sandboxed preview; add/remove; send posts recipients with company header", async () => {
    editorRoutes({ "GET /api/invoices/i1/send-preview": pv(),
      "POST /api/invoices/i1/send": () => issued({ deliveryState: "sent", lastSentAt: T, lastSentTo: ["ap@northview.com", "x@y.com"] }) }, issued());
    mountEditor();
    const dlg = await openDialog();
    await dlg.findByTestId("chip-recipient-ap@northview.com");
    expect(dlg.getByTestId("text-recipient-help").textContent).toBe("To change these for good, edit the customer's email in QuickBooks.");
    expect(dlg.getByTestId("text-send-sender").textContent).toBe("info@highplainsprop.com");
    const frame = dlg.getByTestId("frame-send-preview");
    expect(frame.getAttribute("sandbox")).toBe("");
    fireEvent.click(dlg.getByTestId("button-remove-recipient-board@northview.com"));
    fireEvent.change(dlg.getByTestId("input-add-recipient"), { target: { value: "not-an-email" } });
    fireEvent.click(dlg.getByTestId("button-add-recipient"));
    expect(dlg.getByTestId("text-recipient-invalid")).toBeTruthy();
    fireEvent.change(dlg.getByTestId("input-add-recipient"), { target: { value: "x@y.com; AP@northview.com" } });
    fireEvent.click(dlg.getByTestId("button-add-recipient"));
    expect(dlg.getByTestId("chip-recipient-x@y.com")).toBeTruthy();
    await waitFor(() => expect(dlg.getByTestId("button-send-confirm").hasAttribute("disabled")).toBe(false), { timeout: 2000 });
    fireEvent.click(dlg.getByTestId("button-send-confirm"));
    await waitFor(() => expect(screen.queryByTestId("dialog-send-invoice")).toBeNull());
    const call = sent("POST", "/api/invoices/i1/send")[0];
    expect(call[2]).toEqual({ to: ["ap@northview.com", "x@y.com"] });
    expect(call[3].headers).toMatchObject({ "X-Company-Id": "c1" });
    expect(screen.getByTestId("tile-sent-value").textContent).toBe("Sent");
    expect(screen.getByTestId("text-tile-sent-detail").textContent).toContain("x@y.com");
  });

  it("no recipients disables send; missing sender disables send with error", async () => {
    editorRoutes({ "GET /api/invoices/i1/send-preview": pv({ defaultTo: [], sender: null }) }, issued());
    mountEditor();
    const dlg = await openDialog();
    await dlg.findByTestId("text-no-recipients");
    expect(dlg.getByTestId("text-send-sender-missing").textContent).toContain("info@");
    await new Promise((r) => setTimeout(r, 500));
    expect(dlg.getByTestId("button-send-confirm").hasAttribute("disabled")).toBe(true);
  });

  it("note change refetches preview via URLSearchParams and holds send until fresh", async () => {
    editorRoutes({ "GET /api/invoices/i1/send-preview": pv() }, issued());
    mountEditor();
    const dlg = await openDialog();
    await dlg.findByTestId("frame-send-preview");
    fireEvent.change(dlg.getByTestId("input-send-note"), { target: { value: "Thanks & see you" } });
    expect(dlg.getByTestId("button-send-confirm").hasAttribute("disabled")).toBe(true);
    await waitFor(() => expect(fx.request.mock.calls.some((c) => String(c[1]).includes("note=Thanks+%26+see+you"))).toBe(true), { timeout: 2000 });
    await waitFor(() => expect(dlg.getByTestId("button-send-confirm").hasAttribute("disabled")).toBe(false), { timeout: 2000 });
  });

  it("re-send shows history with date and recipients after a later failed attempt; uncertain blocks", async () => {
    const history = [
      { id: "s1", toAddresses: ["ap@northview.com"], subject: "x", status: "sent", sentAt: T, createdAt: T, sentById: "u1", communicationId: "m1" },
      { id: "s2", toAddresses: ["new@northview.com"], subject: "x", status: "failed", sentAt: null, createdAt: "2026-11-25T10:00:00.000Z", sentById: "u1", communicationId: null },
    ];
    editorRoutes({ "GET /api/invoices/i1/send-preview": pv({ history, blocked: "INVOICE_EMAIL_DELIVERY_UNCERTAIN" }) },
      issued({ deliveryState: "failed", lastSentAt: T, lastSentTo: ["ap@northview.com"] }));
    mountEditor();
    expect((await screen.findByTestId("button-send-invoice")).textContent).toBe("Re-send");
    expect(screen.getByTestId("text-tile-sent-detail").textContent).toContain("ap@northview.com");
    const dlg = await openDialog();
    expect((await dlg.findByTestId("row-send-s1")).textContent).toContain("ap@northview.com");
    expect(dlg.getByTestId("status-send-s2").textContent).toBe("Failed");
    expect(screen.getByTestId("text-send-blocked").textContent).toContain("couldn't confirm");
    expect(dlg.getByTestId("button-send-confirm").hasAttribute("disabled")).toBe(true);
  });

  it("send failure shows a safe translated error and refetches", async () => {
    let gets = 0;
    editorRoutes({ "GET /api/invoices/i1/send-preview": () => { gets++; return pv(); },
      "POST /api/invoices/i1/send": new Error('502: {"error":"INVOICE_EMAIL_FAILED","message":"raw smtp"}') }, issued());
    mountEditor();
    const dlg = await openDialog();
    await waitFor(() => expect(dlg.getByTestId("button-send-confirm").hasAttribute("disabled")).toBe(false), { timeout: 2000 });
    fireEvent.click(dlg.getByTestId("button-send-confirm"));
    expect((await screen.findByTestId("text-send-error")).textContent).toContain("Gmail didn't send");
    expect(document.body.textContent).not.toContain("raw smtp");
    await waitFor(() => expect(gets).toBeGreaterThan(1));
  });

  it("a failed fresh preview disables send even with a previous preview shown", async () => {
    editorRoutes({ "GET /api/invoices/i1/send-preview": (_b: unknown) => pv() }, issued());
    let fail = false;
    const base = handler;
    handler = (m, u, b, o) => (fail && u.includes("send-preview") ? (() => { throw new Error('500: {"error":"X"}'); })() : base(m, u, b, o));
    mountEditor();
    const dlg = await openDialog();
    await waitFor(() => expect(dlg.getByTestId("button-send-confirm").hasAttribute("disabled")).toBe(false), { timeout: 2000 });
    fail = true;
    fireEvent.change(dlg.getByTestId("input-send-note"), { target: { value: "x" } });
    await waitFor(() => expect(screen.queryByTestId("send-preview-stale-error") ?? screen.queryByTestId("send-preview-error")).toBeTruthy(), { timeout: 2000 });
    expect(dlg.getByTestId("button-send-confirm").hasAttribute("disabled")).toBe(true);
  });

  it("a typed but un-added address blocks send until Add, so nothing is dropped", async () => {
    editorRoutes({ "GET /api/invoices/i1/send-preview": pv(), "POST /api/invoices/i1/send": () => issued({ deliveryState: "sent" }) }, issued());
    mountEditor();
    const dlg = await openDialog();
    await waitFor(() => expect(dlg.getByTestId("button-send-confirm").hasAttribute("disabled")).toBe(false), { timeout: 2000 });
    fireEvent.change(dlg.getByTestId("input-add-recipient"), { target: { value: "late@northview.com" } });
    expect(dlg.getByTestId("button-send-confirm").hasAttribute("disabled")).toBe(true);
    expect(dlg.getByTestId("text-send-hint").textContent).toContain("Press Add");
    fireEvent.click(dlg.getByTestId("button-add-recipient"));
    await waitFor(() => expect(dlg.getByTestId("button-send-confirm").hasAttribute("disabled")).toBe(false));
    fireEvent.click(dlg.getByTestId("button-send-confirm"));
    await waitFor(() => expect(sent("POST", "/api/invoices/i1/send")).toHaveLength(1));
    expect((sent("POST", "/api/invoices/i1/send")[0][2] as { to: string[] }).to).toContain("late@northview.com");
  });

  it("Escape does not close the dialog while sending", async () => {
    let release: (v: unknown) => void = () => {};
    editorRoutes({ "GET /api/invoices/i1/send-preview": pv(),
      "POST /api/invoices/i1/send": () => new Promise((r) => { release = r; }) }, issued());
    mountEditor();
    const dlg = await openDialog();
    await waitFor(() => expect(dlg.getByTestId("button-send-confirm").hasAttribute("disabled")).toBe(false), { timeout: 2000 });
    fireEvent.click(dlg.getByTestId("button-send-confirm"));
    await waitFor(() => expect(dlg.getByTestId("button-send-confirm").textContent).toContain("Sending"));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(screen.getByTestId("dialog-send-invoice")).toBeTruthy();
    release(issued({ deliveryState: "sent" }));
    await waitFor(() => expect(screen.queryByTestId("dialog-send-invoice")).toBeNull());
  });

  it("missing PDF never offers send; preview never requested", async () => {
    editorRoutes({}, issued({ pdfObjectKey: null }));
    mountEditor();
    await screen.findByTestId("button-make-pdf");
    expect(screen.queryByTestId("button-send-invoice")).toBeNull();
  });

  it("In QuickBooks list shows sent pills and Send on unsent issued rows that opens the dialog", async () => {
    routes({ "GET /api/invoices/feature": { enabled: true },
      "GET /api/invoices": [issued(), issued({ id: "i2", number: "PR-1002", deliveryState: "sent", lastSentAt: T }), issued({ id: "i3", number: "PR-1003", status: "void" })],
      "GET /api/invoices/i1": issued(), "GET /api/invoices/i1/send-preview": pv() });
    mount(<InvoicingHub view="in_quickbooks" />, "/dashboard/invoicing/in-quickbooks");
    expect((await screen.findByTestId("status-invoice-sent-i1")).textContent).toBe("Not sent");
    expect(screen.getByTestId("status-invoice-sent-i2").textContent).toMatch(/^Sent Nov 24, 2026$/);
    expect(screen.queryByTestId("button-send-invoice-i2")).toBeNull();
    expect(screen.queryByTestId("button-send-invoice-i3")).toBeNull();
    fireEvent.click(screen.getByTestId("button-send-invoice-i1"));
    const dlg = within(await screen.findByTestId("dialog-send-invoice"));
    await dlg.findByTestId("chip-recipient-ap@northview.com");
  });

  it("translates every send error code in en and es and wording key labels exist", async () => {
    const codes = ["INVOICE_EMAIL_MAILBOX_UNAVAILABLE", "INVOICE_EMAIL_IN_PROGRESS", "INVOICE_EMAIL_DELIVERY_UNCERTAIN", "INVOICE_EMAIL_RECEIPT_FAILED",
      "INVOICE_EMAIL_FAILED", "INVOICE_EMAIL_TOO_LARGE", "PDF_NOT_READY", "INVOICE_EMAIL_MIRROR_MISSING"];
    for (const lng of ["en", "es"]) {
      await i18n.changeLanguage(lng);
      const t = (k: string, o?: Record<string, unknown>) => i18n.t(k, o) as string;
      for (const c of codes) expect(invoiceErrorMessage(new Error(`409: {"error":"${c}"}`), t)).not.toMatch(/invoiceCenter\./);
      for (const k of ["invoice_snow", "invoice_revised", "statement"]) expect(i18n.exists(`emailWording.keys.${k}`)).toBe(true);
    }
  });
});
