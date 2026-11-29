// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { Route, Router } from "wouter";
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
import { moveWithinGroup } from "@/components/invoices/InvoiceLinesCard";
import { EditQuotedPriceField, EstimateInvoicingPanel, TicketInvoicingCard } from "@/components/invoices/TicketInvoicing";
import { quotedPriceMode, splitDollarFigures } from "@/lib/invoiceSources";
import { ChangeOrderNotice, ChangeOrdersSection, SupplementalContext } from "@/components/invoices/InvoiceChangeOrders";
import type { InvoiceChangeOrderDto, InvoiceDetailDto } from "@shared/schema";

const T = "2026-11-24T22:10:00.000Z";
const ready = { ready: true, problems: [], warnings: [] };
function line(id: string, over: Record<string, unknown> = {}) {
  return { id, companyId: "c1", invoiceId: "i1", displayOrder: 0, category: "landscape_labor", description: `Line ${id}`, quantity: "2.00", unit: "hr",
    rateCents: 8500, amountCents: 17000, sourceType: "manual", sourceId: null, sourceLabel: null, rateKey: null, termId: null, rateSource: null,
    resolvedRateCents: null, live: true, addedById: null, createdAt: T, updatedAt: T, ...over };
}
function inv(over: Record<string, unknown> = {}): Record<string, unknown> {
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

type Handler = (method: string, url: string, body: unknown) => unknown;
let handler: Handler;
const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { "Content-Type": "application/json" } });
function routes(map: Record<string, unknown>) {
  map = { "GET /api/invoices/change-orders": [], ...map };
  handler = (method, url, body) => {
    const key = `${method} ${url.split("?")[0]}`;
    if (!(key in map)) throw new Error(`404: {"error":"NOT_MOCKED","key":"${key}"}`);
    const v = map[key];
    if (v instanceof Error) throw v;
    return typeof v === "function" ? (v as (b: unknown) => unknown)(body) : v;
  };
}
beforeEach(async () => {
  queryClient.clear();
  fx.user = { id: "u1", activeCompanyId: "c1", activeRole: "office", accessRole: "office", activeTags: [], isSuperAdminBool: false };
  fx.request.mockReset();
  fx.request.mockImplementation(async (m: string, u: string, b: unknown) => json(await handler(m, u, b)));
  await i18n.changeLanguage("en");
});

describe("IC10 accepted change orders", () => {
  const change = (over: Partial<InvoiceChangeOrderDto> = {}): InvoiceChangeOrderDto => ({
    estimateId: "e1", estimateNumber: "EST-2026-0042", versionId: "v3", version: 3, differenceCents: 25000,
    originals: [{ id: "original", number: "PR-1001", status: "issued", preTaxTotalCents: 45000 }],
    reviseInvoice: { id: "original", number: "PR-1001" }, ...over,
  });
  it.each([25000, -10000, 0])("shows the estimate panel's exact amount case %s", async differenceCents => {
    routes({ "GET /api/invoices/feature": { enabled: true }, "GET /api/invoices/sources/estimate/e1": {
      invoices: [], acceptedTotalCents: 45000 + differenceCents, invoicedTotalCents: 45000, differenceCents: -differenceCents,
      acceptedEstimate: { id: "e1", number: "EST-2026-0042" }, changeOrder: change({ differenceCents }),
    } });
    mount(<EstimateInvoicingPanel estimateId="e1" />);
    await screen.findByTestId("text-estimate-accepted-total");
    if (differenceCents > 0) {
      expect(screen.getByText("EST-2026-0042 v3 adds $250.00 over what's been invoiced")).toBeTruthy();
      expect(screen.getByTestId("button-create-supplement")).toBeTruthy();
    } else if (differenceCents < 0) {
      expect(screen.getByText("EST-2026-0042 v3 is $100.00 less than what's been invoiced")).toBeTruthy();
      expect(screen.getByTestId("button-revise-change-order").textContent).toBe("Revise PR-1001");
    } else expect(screen.queryByTestId("change-order-e1")).toBeNull();
  });
  it("creates a supplemental using the captured company/version and ignores duplicate clicks", async () => {
    let finish!: (value: unknown) => void;
    routes({ "POST /api/invoices/estimates/e1/supplement": () => new Promise(resolve => { finish = resolve; }) });
    mount(<><ChangeOrderNotice change={change()} companyId="c1" userId="u1" />
      <Route path="/dashboard/invoicing/invoices/i2"><div data-testid="new-supplement">New draft</div></Route></>);
    const button = screen.getByTestId("button-create-supplement");
    fireEvent.click(button); fireEvent.click(button);
    expect(sent("POST", "/api/invoices/estimates/e1/supplement")).toHaveLength(1);
    expect(sent("POST", "/api/invoices/estimates/e1/supplement")[0].slice(2)).toEqual([
      { versionId: "v3" }, { headers: { "X-Company-Id": "c1" } },
    ]);
    await act(async () => finish(inv({ id: "i2", supplementsInvoiceId: "original" })));
    await screen.findByTestId("new-supplement");
  });
  it("drops a late supplemental response after a company switch", async () => {
    let finish!: (value: unknown) => void;
    routes({ "POST /api/invoices/estimates/e1/supplement": () => new Promise(resolve => { finish = resolve; }) });
    const { hook } = memoryLocation({ path: "/" });
    const ui = (companyId: string) => <QueryClientProvider client={queryClient}><Router hook={hook}>
      <ChangeOrderNotice key={companyId} change={change()} companyId={companyId} userId="u1" />
      <Route path="/dashboard/invoicing/invoices/i2"><div data-testid="new-supplement">New draft</div></Route>
    </Router></QueryClientProvider>;
    const view = render(ui("c1"));
    fireEvent.click(screen.getByTestId("button-create-supplement"));
    fx.user = { ...fx.user, activeCompanyId: "c2" };
    view.rerender(ui("c2"));
    await act(async () => finish(inv({ id: "i2" })));
    expect(screen.queryByTestId("new-supplement")).toBeNull();
  });
  it("opens an eligible unpaid revision instead of creating a supplement", async () => {
    routes({ "POST /api/invoices/original/revise": inv({ id: "i2", supersedesInvoiceId: "original" }) });
    mount(<ChangeOrderNotice change={change({ differenceCents: -1000 })} companyId="c1" userId="u1" />);
    fireEvent.click(screen.getByTestId("button-revise-change-order"));
    await waitFor(() => expect(sent("POST", "/api/invoices/original/revise")).toHaveLength(1));
    expect(sent("POST", "/api/invoices/estimates/e1/supplement")).toHaveLength(0);
  });
  it("shows bookkeeper guidance for paid/partial originals and hides revision for billing-tagged staff", () => {
    const view = mount(<ChangeOrderNotice change={change({ differenceCents: -1000, reviseInvoice: null })} companyId="c1" userId="u1" />);
    expect(screen.getByTestId("text-credit-guidance").textContent).toBe("Ask the bookkeeper about a credit");
    expect(screen.queryByTestId("button-create-supplement")).toBeNull();
    fx.user = { ...fx.user, activeRole: "field", accessRole: "field", activeTags: ["billing"] };
    view.rerender(<QueryClientProvider client={queryClient}><Router><ChangeOrderNotice change={change({ differenceCents: -1000 })} companyId="c1" userId="u1" /></Router></QueryClientProvider>);
    expect(screen.queryByTestId("button-revise-change-order")).toBeNull();
  });
  it("shows positive and negative queue prompts and omits zero", async () => {
    routes({ "GET /api/invoices/change-orders": [change(), change({ estimateId: "e2", differenceCents: -1000, reviseInvoice: null }), change({ estimateId: "e3", differenceCents: 0 })] });
    mount(<ChangeOrdersSection companyId="c1" userId="u1" />);
    await screen.findByTestId("change-order-e1");
    expect(screen.getByTestId("change-order-e2")).toBeTruthy();
    expect(screen.queryByTestId("change-order-e3")).toBeNull();
    expect(screen.getAllByText("EST-2026-0042", { selector: "a" })).toHaveLength(2);
    expect(sent("GET", "/api/invoices/change-orders")[0][3].headers).toMatchObject({ "X-Company-Id": "c1" });
  });
  it("renders nothing for a zero-only queue response", async () => {
    routes({ "GET /api/invoices/change-orders": [change({ differenceCents: 0 })] });
    mount(<ChangeOrdersSection companyId="c1" userId="u1" />);
    await waitFor(() => expect(sent("GET", "/api/invoices/change-orders")).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId("section-change-orders")).toBeNull());
  });
  it("explains the supplemental and links both invoice directions", () => {
    const invoice = inv({ supplementalContext: { original: change().originals[0], estimateId: "e1", estimateNumber: "EST-2026-0042", version: 3 },
      supplementalInvoices: [{ id: "i2", number: "PR-1002", status: "draft", preTaxTotalCents: 1000 }] });
    mount(<SupplementalContext invoice={invoice as unknown as InvoiceDetailDto} />);
    expect(screen.getByTestId("banner-supplemental").textContent).toContain("The original invoice is unchanged");
    expect(screen.getByText("Supplemental to PR-1001").getAttribute("href")).toBe("/dashboard/invoicing/invoices/original");
    expect(screen.getByTestId("links-supplemental").querySelector("a")?.getAttribute("href")).toBe("/dashboard/invoicing/invoices/i2");
  });
  it("blocks a mismatched supplemental with both figures and accepts an explicit note", async () => {
    let current = inv({ supplementsInvoiceId: "original", pushReadiness: { ready: false, warnings: [],
      problems: [{ code: "SUPPLEMENT_TOTAL_MISMATCH", actualCents: 17000, expectedCents: 15000 }] } });
    routes({ "GET /api/invoices/feature": { enabled: true }, "GET /api/invoices/i1": () => current,
      "GET /api/invoices/i1/events": [], "POST /api/invoices/i1/acknowledge-estimate-total": () => {
        current = { ...current, pushReadiness: ready }; return current;
      } });
    mountEditor();
    expect((await screen.findByTestId("banner-estimate-mismatch")).textContent).toContain("This supplemental is $170.00 and the change order is $150.00");
    expect(screen.getByTestId("readiness-SUPPLEMENT_TOTAL_MISMATCH")).toBeTruthy();
    fireEvent.click(screen.getByTestId("button-acknowledge-mismatch"));
    fireEvent.change(screen.getByTestId("input-mismatch-note"), { target: { value: "Customer approved separate reduction treatment" } });
    fireEvent.click(screen.getByTestId("button-acknowledge-mismatch-confirm"));
    await waitFor(() => expect(screen.queryByTestId("banner-estimate-mismatch")).toBeNull());
    expect(sent("POST", "/api/invoices/i1/acknowledge-estimate-total")[0][2]).toEqual({ note: "Customer approved separate reduction treatment" });
  });
});
afterEach(cleanup);
function mount(el: React.ReactNode, path = "/") {
  const { hook } = memoryLocation({ path });
  return render(<QueryClientProvider client={queryClient}><TooltipProvider><Router hook={hook}>{el}</Router></TooltipProvider></QueryClientProvider>);
}
function mountEditor() {
  return mount(<Route path="/dashboard/invoicing/invoices/:id" component={InvoiceEditorPage} />, "/dashboard/invoicing/invoices/i1");
}
const sent = (method: string, url: string) => fx.request.mock.calls.filter((c) => c[0] === method && c[1] === url);
const job = (over: Record<string, unknown> = {}) => ({ id: "t1", title: "Replace 3 dead junipers", typeName: "Task", statusName: "Ready to invoice",
  completedAt: T, workCompletedDate: "2026-11-20T19:00:00.000Z", quotedPriceCents: 45000, quotedBy: "Randy", quotedAt: T, quoteChanged: false,
  notes: [{ id: "n1", body: "Old note", author: "Sam", createdAt: "2026-11-01T12:00:00Z" }, { id: "n2", body: "Customer agreed to $450 plus $1,200.50 for limbs", author: "Randy", createdAt: T }], ...over });

describe("IC9 revision editor", () => {
  const family = [
    { id: "i0", revision: 0, status: "superseded", issuedAt: T, pdfObjectKey: "r0.pdf" },
    { id: "i1", revision: 1, status: "draft", issuedAt: null, pdfObjectKey: null },
  ];
  function editorRoutes(current: Record<string, unknown>, extra: Record<string, unknown> = {}) {
    routes({ "GET /api/invoices/feature": { enabled: true }, "GET /api/invoices/i1": current, "GET /api/invoices/i1/events": [],
      "GET /api/invoices/payments/status": { running: false, lastCheckedAt: T },
      "POST /api/invoices/payments/refresh": { running: false, lastCheckedAt: T }, ...extra });
  }
  it.each(["admin", "office"])("%s can start an unpaid revision with a company-bound request", async role => {
    fx.user.activeRole = role;
    editorRoutes(inv({ status: "issued", paymentState: "unpaid" }), { "POST /api/invoices/i1/revise": inv({ id: "i2", revision: 1, supersedesInvoiceId: "i1" }),
      "GET /api/invoices/i2": inv({ id: "i2", revision: 1, supersedesInvoiceId: "i1" }), "GET /api/invoices/i2/events": [] });
    mountEditor();
    fireEvent.click(await screen.findByTestId("button-revise-invoice"));
    fireEvent.click(screen.getByTestId("button-confirm-revise"));
    await waitFor(() => expect(sent("POST", "/api/invoices/i1/revise")).toHaveLength(1));
    expect(sent("POST", "/api/invoices/i1/revise")[0][3].headers["X-Company-Id"]).toBe("c1");
    await screen.findByTestId("revision-banner");
  });
  it("hides Revise from billing-tagged non-office users and disables it when paid", async () => {
    fx.user.activeRole = "account_manager"; fx.user.activeTags = ["billing"];
    editorRoutes(inv({ status: "issued", paymentState: "unpaid" }));
    const view = mountEditor(); await screen.findByTestId("page-invoice-editor");
    expect(screen.queryByTestId("button-revise-invoice")).toBeNull();
    view.unmount(); queryClient.clear(); fx.user.activeRole = "office";
    editorRoutes(inv({ status: "issued", paymentState: "paid" }));
    mountEditor(); expect((await screen.findByTestId("button-revise-invoice") as HTMLButtonElement).disabled).toBe(true);
  });
  it("warns on partial payment and shows diff, frozen date and read-only revision history", async () => {
    editorRoutes(inv({ revision: 1, supersedesInvoiceId: "i0", paymentState: "partial", txnDate: "2026-01-10", revisions: family, totalCents: 10000, taxCents: 0,
      revisionChanges: { added: 2, removed: 1, changed: 3, beforeCents: 10000, afterCents: 17000 } }));
    mountEditor();
    expect((await screen.findByTestId("revision-banner")).textContent).toContain("Revision 1 of PR-1001");
    expect(screen.getByTestId("revision-banner").textContent).toContain("partially paid");
    expect(screen.getByTestId("revision-diff").textContent).toContain("2 lines added · 1 removed · 3 changed");
    expect(screen.getByTestId("revision-diff").textContent).toContain("$100.00 → $170.00");
    expect((screen.getByTestId("input-invoice-date") as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByTestId("text-invoice-total")).toBeNull();
    expect(screen.getByTestId("text-invoice-tax").textContent).toBe("—");
    expect(within(screen.getByTestId("revision-history")).getByText(/Rev 0/).getAttribute("href")).toContain("/i0");
  });
  it("cancels without deletion, explains restoration and displays the retained row", async () => {
    let cur = inv({ revision: 1, supersedesInvoiceId: "i0", revisions: family });
    routes({ "GET /api/invoices/feature": { enabled: true }, "GET /api/invoices/i1": () => cur, "GET /api/invoices/i1/events": [],
      "POST /api/invoices/i1/cancel": () => { cur = { ...cur, status: "cancelled", cancelReason: "Keep original" }; return cur; } });
    mountEditor(); fireEvent.click(await screen.findByTestId("button-cancel-draft"));
    expect(screen.getByTestId("dialog-cancel-draft").textContent).toContain("restore the issued invoice");
    fireEvent.change(screen.getByTestId("input-cancel-reason"), { target: { value: "Keep original" } });
    fireEvent.click(screen.getByTestId("button-cancel-draft-confirm"));
    await screen.findByTestId("banner-cancelled");
    expect(sent("POST", "/api/invoices/i1/cancel")[0][2]).toEqual({ reason: "Keep original" });
    expect(sent("DELETE", "/api/invoices/i1")).toHaveLength(0);
    expect(screen.queryByTestId("input-invoice-title")).toBeNull();
  });
  it("shows stored-PDF history, both sends and no edit controls on a superseded row", async () => {
    editorRoutes(inv({ status: "superseded", revision: 0, revisions: family, pdfObjectKey: "r0.pdf",
      revisionSends: [{ id: "s0", revision: 0, sentAt: T, to: ["fixture@example.invalid"] },
        { id: "s1", revision: 1, sentAt: T, to: ["fixture@example.invalid"] }] }));
    mountEditor(); await screen.findByTestId("revision-history");
    expect(screen.getByTestId("revision-send-history").textContent).toContain("Rev 0");
    expect(screen.getByTestId("revision-send-history").textContent).toContain("Rev 1");
    expect(screen.getByTestId("button-issued-pdf")).toBeTruthy();
    expect(screen.queryByTestId("input-invoice-title")).toBeNull();
    expect(screen.queryByTestId("button-send-invoice")).toBeNull();
    expect(screen.queryByTestId("button-revise-invoice")).toBeNull();
  });
});

describe("IC8 draft editor", () => {
  it("ticket-sourced draft: read-only location, source rail, notes newest first with dollars highlighted, no delete on source line", async () => {
    routes({ "GET /api/invoices/feature": { enabled: true }, "GET /api/invoices/i1/events": [],
      "GET /api/invoices/i1": inv({ sourceJob: job(), lines: [line("l1", { sourceType: "ticket", sourceId: "t1" }), line("l2", { displayOrder: 1 })] }) });
    mountEditor();
    await screen.findByTestId("card-source-job");
    expect(screen.getByTestId("chip-location-from-job").textContent).toBe("From the job");
    expect(screen.queryByTestId("input-work-location-label")).toBeNull();
    expect(screen.getByTestId("link-source-job").getAttribute("href")).toBe("/dashboard/tickets/t1");
    expect(screen.getByTestId("text-source-job-closes").textContent).toContain("closes when this invoice is pushed");
    const notes = screen.getAllByTestId(/^pricing-note-/).map((n) => n.dataset.testid);
    expect(notes).toEqual(["pricing-note-n2", "pricing-note-n1"]);
    expect(screen.getAllByTestId("highlight-dollar").map((m) => m.textContent)).toEqual(["$450", "$1,200.50"]);
    expect(screen.queryByTestId("button-line-delete-l1")).toBeNull();
    expect(screen.getByTestId("button-line-delete-l2")).toBeTruthy();
  });
  it("quoted price change shows Apply and posts apply-quote", async () => {
    let cur = inv({ sourceJob: job({ quotedPriceCents: 52000, quoteChanged: true }), lines: [line("l1", { sourceType: "ticket" })] });
    routes({ "GET /api/invoices/feature": { enabled: true }, "GET /api/invoices/i1/events": [], "GET /api/invoices/i1": () => cur,
      "POST /api/invoices/i1/apply-quote": () => { cur = { ...cur, sourceJob: job({ quotedPriceCents: 52000 }) }; return cur; } });
    mountEditor();
    expect((await screen.findByTestId("banner-quote-changed")).textContent).toContain("Quoted price changed to $520.00");
    fireEvent.click(screen.getByTestId("button-apply-quote"));
    await waitFor(() => expect(screen.queryByTestId("banner-quote-changed")).toBeNull());
    expect(sent("POST", "/api/invoices/i1/apply-quote")[0][2]).toEqual({});
    expect(sent("POST", "/api/invoices/i1/apply-quote")[0][3].headers["X-Company-Id"]).toBe("c1");
  });
  it("estimate mismatch shows both totals and requires a note", async () => {
    let cur = inv({ acceptedEstimate: { id: "e1", number: "EST-2026-0042", version: 2, totalCents: 18000 },
      pushReadiness: { ready: false, problems: [{ code: "ESTIMATE_TOTAL_MISMATCH", expectedCents: 18000, actualCents: 17000 }], warnings: [] } });
    routes({ "GET /api/invoices/feature": { enabled: true }, "GET /api/invoices/i1/events": [], "GET /api/invoices/i1": () => cur,
      "POST /api/invoices/i1/acknowledge-estimate-total": () => { cur = { ...cur, pushReadiness: ready }; return cur; } });
    mountEditor();
    await screen.findByTestId("banner-estimate-mismatch");
    expect(screen.getByTestId("text-mismatch-expected").textContent).toBe("$180.00");
    expect(screen.getByTestId("text-mismatch-actual").textContent).toBe("$170.00");
    expect(screen.getByTestId("readiness-ESTIMATE_TOTAL_MISMATCH")).toBeTruthy();
    fireEvent.click(screen.getByTestId("button-acknowledge-mismatch"));
    expect((screen.getByTestId("button-acknowledge-mismatch-confirm") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId("input-mismatch-note"), { target: { value: "Customer dropped one shrub" } });
    fireEvent.click(screen.getByTestId("button-acknowledge-mismatch-confirm"));
    await waitFor(() => expect(screen.queryByTestId("banner-estimate-mismatch")).toBeNull());
    expect(sent("POST", "/api/invoices/i1/acknowledge-estimate-total")[0][2]).toEqual({ note: "Customer dropped one shrub" });
  });
  it("sectioned invoice groups by section and new lines pick a section", async () => {
    const cur = inv({ lines: [line("a", { sectionLabel: "Front entrance", sourceType: "estimate_line" }), line("b", { displayOrder: 1, sectionLabel: "Mailboxes", category: "plants", sourceType: "estimate_line" })] });
    routes({ "GET /api/invoices/feature": { enabled: true }, "GET /api/invoices/i1/events": [], "GET /api/invoices/i1": cur,
      "POST /api/invoices/i1/lines": () => cur });
    mountEditor();
    await screen.findByTestId("group-section-Front entrance");
    expect(screen.getByTestId("group-section-Mailboxes")).toBeTruthy();
    expect(screen.getByTestId("text-section-total-Front entrance").textContent).toBe("$170.00");
    expect(screen.queryByTestId("group-landscape_labor")).toBeNull();
    const trigger = screen.getByTestId("button-add-line");
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.click(await screen.findByTestId("item-add-line-section-Additional work"));
    await waitFor(() => expect(sent("POST", "/api/invoices/i1/lines")).toHaveLength(1));
    expect(sent("POST", "/api/invoices/i1/lines")[0][2]).toMatchObject({ sectionLabel: "Additional work" });
  });
  it("category invoices are unchanged: category groups, editable location, no section key", async () => {
    routes({ "GET /api/invoices/feature": { enabled: true }, "GET /api/invoices/i1/events": [], "GET /api/invoices/i1": inv() });
    mountEditor();
    await screen.findByTestId("group-landscape_labor");
    expect(screen.getByTestId("input-work-location-label")).toBeTruthy();
    expect(screen.queryByTestId("card-source-job")).toBeNull();
    expect(moveWithinGroup([line("x"), line("y", { displayOrder: 1 })] as never, "y", -1)).toEqual(["y", "x"]);
  });
});

describe("IC8 To invoice", () => {
  it("counts missing jobs once and displays the discounted pre-tax draft amount", async () => {
    routes({ "GET /api/invoices/feature": { enabled: true },
      "GET /api/invoices": [inv({ subtotalCents: 250000, preTaxTotalCents: 225000 })],
      "GET /api/pending-invoices": [{ id: "legacy", kind: "invoice" }, { id: "already", kind: "stranded" }],
      "GET /api/invoices/jobs/waiting": [{ id: "missing", title: "Needs a draft", customerName: "Fixture", typeName: "Task" }] });
    mount(<InvoicingHub view="to_invoice" />);
    const row = await screen.findByTestId("row-invoice-i1");
    expect(within(row).getByText("$2,250.00")).toBeTruthy();
    expect(within(row).queryByText("$2,500.00")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("rail-to_invoice").textContent).toBe("To invoice3"));
  });
  it("lists jobs waiting for a draft, keeps BillingView, and Create draft opens the new draft", async () => {
    routes({ "GET /api/invoices/feature": { enabled: true }, "GET /api/invoices": [], "GET /api/invoices/runs/monthly/reminder": null,
      "GET /api/invoices/jobs/waiting": [{ id: "t9", title: "Ash limb removal", customerName: "Northview Townhomes", typeName: "Task" }],
      "POST /api/invoices/jobs/t9/draft": inv({ id: "new1" }) });
    mount(<InvoicingHub view="to_invoice" />, "/dashboard/invoicing");
    expect((await screen.findByTestId("status-waiting-job-t9")).textContent).toBe("Waiting for a draft");
    expect(screen.getByTestId("billing-view")).toBeTruthy();
    fireEvent.click(screen.getByTestId("button-create-draft-t9"));
    await waitFor(() => expect(sent("POST", "/api/invoices/jobs/t9/draft")).toHaveLength(1));
    expect(sent("POST", "/api/invoices/jobs/t9/draft")[0][2]).toEqual({});
  });
  it("flag off never asks for waiting jobs", async () => {
    routes({ "GET /api/invoices/feature": { enabled: false } });
    mount(<InvoicingHub view="to_invoice" />, "/dashboard/invoicing");
    await screen.findByTestId("legacy-billing-page");
    expect(sent("GET", "/api/invoices/jobs/waiting")).toHaveLength(0);
  });
});

describe("IC8 ticket and estimate", () => {
  const panel = (over: Record<string, unknown> = {}) => ({ invoices: [{ id: "inv7", number: "PR-1007", status: "draft", preTaxTotalCents: 45000 }],
    acceptedTotalCents: null, differenceCents: null, acceptedEstimate: null, ...over });
  it("quoted price rules", () => {
    expect(quotedPriceMode("no_invoice", null)).toBe("hidden");
    expect(quotedPriceMode("invoice_required", null)).toBe("editable");
    expect(quotedPriceMode("invoice_required", { number: "EST-1" })).toBe("estimate");
    expect(splitDollarFigures("no money here")).toEqual([{ text: "no money here", dollar: false }]);
  });
  it("ticket card links invoice chips to the editor and saves the quoted price in cents", async () => {
    routes({ "GET /api/invoices/feature": { enabled: true }, "GET /api/invoices/sources/ticket/t1": panel(), "PATCH /api/tickets/t1": {} });
    mount(<TicketInvoicingCard ticket={{ id: "t1", billingBehavior: "invoice_required", quotedPriceCents: null }} editable />);
    expect((await screen.findByTestId("chip-invoice-inv7")).getAttribute("href")).toBe("/dashboard/invoicing/invoices/inv7");
    fireEvent.change(screen.getByTestId("input-quoted-price"), { target: { value: "450.5" } });
    fireEvent.blur(screen.getByTestId("input-quoted-price"));
    await waitFor(() => expect(sent("PATCH", "/api/tickets/t1")).toHaveLength(1));
    expect(sent("PATCH", "/api/tickets/t1")[0][2]).toEqual({ quotedPriceCents: 45050 });
  });
  it("discovers the post-commit draft without reloading a ready ticket", async () => {
    let calls = 0;
    routes({ "GET /api/invoices/feature": { enabled: true },
      "GET /api/invoices/sources/ticket/t1": () => ++calls === 1 ? panel({ invoices: [] }) : panel() });
    mount(<TicketInvoicingCard ticket={{ id: "t1", billingBehavior: "invoice_required" }} editable waitingForDraft />);
    expect(await screen.findByTestId("text-no-invoices")).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("chip-invoice-inv7")).toBeTruthy(), { timeout: 4000 });
    expect(calls).toBeGreaterThanOrEqual(2);
  });
  it("accepted estimate replaces the quote with Priced by EST", async () => {
    routes({ "GET /api/invoices/feature": { enabled: true }, "GET /api/invoices/sources/ticket/t1": panel({ acceptedEstimate: { id: "e1", number: "EST-2026-0042" } }) });
    mount(<TicketInvoicingCard ticket={{ id: "t1", billingBehavior: "invoice_required", quotedPriceCents: null }} editable />);
    expect((await screen.findByTestId("text-priced-by-estimate")).textContent).toContain("Priced by EST-2026-0042");
    expect(screen.queryByTestId("input-quoted-price")).toBeNull();
  });
  it("edit dialog field shows only for invoice-required tickets", async () => {
    routes({ "GET /api/invoices/feature": { enabled: true }, "GET /api/invoices/sources/ticket/t1": panel() });
    const { unmount } = mount(<EditQuotedPriceField ticketId="t1" billingBehavior="invoice_required" value="" onChange={() => {}} />);
    await screen.findByTestId("input-edit-quoted-price");
    unmount();
    mount(<EditQuotedPriceField ticketId="t1" billingBehavior="no_invoice" value="" onChange={() => {}} />);
    await waitFor(() => expect(sent("GET", "/api/invoices/sources/ticket/t1").length).toBeGreaterThan(0));
    expect(screen.queryByTestId("input-edit-quoted-price")).toBeNull();
  });
  it("flag off: ticket card renders nothing", async () => {
    routes({ "GET /api/invoices/feature": { enabled: false } });
    mount(<TicketInvoicingCard ticket={{ id: "t1", billingBehavior: "invoice_required" }} editable />);
    await waitFor(() => expect(sent("GET", "/api/invoices/feature")).toHaveLength(1));
    expect(screen.queryByTestId("card-ticket-invoicing")).toBeNull();
    expect(sent("GET", "/api/invoices/sources/ticket/t1")).toHaveLength(0);
  });
  it("estimate Invoicing panel shows totals and difference", async () => {
    routes({ "GET /api/invoices/feature": { enabled: true },
      "GET /api/invoices/sources/estimate/e1": panel({ acceptedTotalCents: 48000, differenceCents: -3000, acceptedEstimate: { id: "e1", number: "EST-2026-0042" } }) });
    mount(<EstimateInvoicingPanel estimateId="e1" />);
    expect((await screen.findByTestId("text-estimate-accepted-total")).textContent).toBe("$480.00");
    expect(screen.getByTestId("text-estimate-invoiced-total").textContent).toBe("$450.00");
    expect(screen.getByTestId("text-estimate-difference").textContent).toBe("−$30.00");
  });
});
