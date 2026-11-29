// @vitest-environment jsdom
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const fx = vi.hoisted(() => ({
  user: { id: "u1", activeCompanyId: "c1", activeRole: "office", activeTags: [] as string[] } as Record<string, unknown>,
  request: null as unknown as ReturnType<typeof vi.fn>,
}));
vi.mock("@/lib/queryClient", async (orig) => {
  const real = await orig<typeof import("@/lib/queryClient")>();
  fx.request = vi.fn();
  return { ...real, apiRequest: (...a: unknown[]) => (fx.request as unknown as (...x: unknown[]) => unknown)(...a) };
});
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: fx.user }) }));
vi.mock("@/hooks/use-breadcrumbs", () => ({ useSetBreadcrumbs: () => {} }));
vi.mock("@/pages/BillingPage", () => ({ default: () => <div>legacy</div> }));
vi.mock("@/pages/QboCustomerReview", () => ({ default: () => <div>review</div> }));
vi.mock("@/components/BillingView", () => ({ default: () => <div data-testid="billing-view">waiting</div> }));

import i18n from "@/i18n";
import { queryClient } from "@/lib/queryClient";
import { TooltipProvider } from "@/components/ui/tooltip";
import MonthlyContractBillingPage, { buildRows, currentStep, monthLabel, contractLabel } from "./MonthlyContractBilling";
import { InvoicingHub } from "./InvoicingHub";
import { invoicingRailSections } from "@/components/invoices/InvoicingRail";
import { nextMonthStart } from "@/lib/invoices";

const T = "2026-11-24T22:10:00.000Z";
const MONTH = nextMonthStart();
it("uses the translated contract form and billing pattern labels", () => {
  expect(contractLabel([{ seasonLabel: "2026", form: "ours", billingType: "equal_monthly" }], i18n.t))
    .toBe("2026 · Our form · Equal monthly payments");
});
const src = (over: Record<string, unknown> = {}) => ({ paymentId: "p1", termId: "t1", agreementId: "a1", customerId: "cust1", customerName: "Aspen Ridge HOA",
  seasonLabel: "2026", form: "Full service", billingType: "Monthly", component: "Contract", isFee: false, amountCents: 125000, po: null, reviewNote: null, ...over });
const group = (over: Record<string, unknown> = {}) => ({ key: "cust1:MA", customerId: "cust1", customerName: "Aspen Ridge HOA", prefix: "MA",
  lines: [{ ...src(), category: "grounds_contract" }], amountCents: 125000, poNumber: "PO-77", memo: null, contractName: "2026 · Full service · Monthly",
  recipientCount: 2, termsLabel: "Net 30", ...over });
function inv(over: Record<string, unknown> = {}) {
  return { id: "i1", companyId: "c1", customerId: "cust2", invoicePrefix: "MA", invoiceSeq: 1047, revision: 0, kind: "monthly", periodMonth: MONTH,
    title: "contract billing", status: "draft", qboState: "not_pushed", deliveryState: "not_sent", paymentState: "unpaid", txnDate: MONTH, dueDate: null,
    termsLabel: null, poNumber: null, memo: null, billToSnapshot: null, workLocationSnapshot: null, subtotalCents: 50000, workLocationLabel: null,
    workLocationDescription: null, laborDiscountKind: null, laborDiscountValue: null, laborDiscountLabel: null, totalDiscountKind: null, totalDiscountValue: null,
    totalDiscountLabel: null, laborDiscountCents: 0, totalDiscountCents: 0, preTaxTotalCents: 50000, taxCents: null, totalCents: null, balanceCents: null,
    qboInvoiceId: null, qboSyncToken: null, qboDocNumber: null, qboLastSyncedAt: null, supersedesInvoiceId: null, pdfObjectKey: null, sourceSummary: "Contract",
    createdById: null, issuedById: null, issuedAt: null, cancelledAt: null, cancelReason: null, createdAt: T, updatedAt: T,
    number: "MA-1047", customerName: "Prairie Commons", lineCount: 1, unpricedCount: 0, pushReadiness: { ready: true, problems: [], warnings: [] },
    lines: [], propertyAddress: "", ...over };
}
function run(over: Record<string, unknown> = {}) {
  return { month: MONTH, period: "December 2026", groups: [group()], invoices: [], snowTmCount: 6,
    exceptions: [
      { ...src({ paymentId: "p2", customerName: "Ridge Bank", component: "Contract" }), reasons: ["customer_unlinked"] },
      { ...src({ paymentId: "p3", customerName: "Elm Court", reviewNote: "Price changed" }), reasons: ["needs_review"] },
      { ...src({ paymentId: "p4", customerName: "1st Bank", component: "Branch 12" }), reasons: ["category_missing"] },
      { ...src({ paymentId: "p5", customerName: "1st Bank", component: "Branch 14" }), reasons: ["category_missing"] },
      { ...src({ paymentId: "p6", customerName: "Oak Way" }), reasons: ["already_billed"], invoiceNumber: "MA-1031" },
    ],
    totals: { invoiceCount: 1, maCount: 1, snCount: 0, amountCents: 125000, needsAttention: 4 }, ...over };
}

let map: Record<string, unknown>;
const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { "Content-Type": "application/json" } });
beforeEach(async () => {
  queryClient.clear();
  fx.user = { id: "u1", activeCompanyId: "c1", activeRole: "office", activeTags: [] };
  fx.request.mockReset();
  fx.request.mockImplementation(async (m: string, u: string, b: unknown) => {
    const key = `${m} ${u.split("?")[0]}`;
    if (!(key in map)) {
      if (key === "GET /api/invoices/payments/status") return json({ lastCheckedAt: null, running: false });
      throw new Error(`404: {"error":"NOT_MOCKED","key":"${key}"}`);
    }
    const v = map[key];
    if (v instanceof Error) throw v;
    return json(typeof v === "function" ? await (v as (x: unknown) => unknown)(b) : v);
  });
  await i18n.changeLanguage("en");
});
afterEach(cleanup);
const base = { "GET /api/invoices/feature": { enabled: true }, "GET /api/invoices": [], "GET /api/pending-invoices": [] };
function mount(el: React.ReactNode, path = "/dashboard/invoicing/runs/monthly") {
  const { hook } = memoryLocation({ path });
  return render(<QueryClientProvider client={queryClient}><TooltipProvider><Router hook={hook}>{el}</Router></TooltipProvider></QueryClientProvider>);
}
const calls = (m: string, u: string) => fx.request.mock.calls.filter((c) => c[0] === m && c[1] === u);

describe("IC7 monthly contract billing", () => {
  it("adds a Runs rail group and labels months by calendar", () => {
    const s = invoicingRailSections((k) => k, { drafts: 0, billing: 0 });
    expect(s.find((x) => x.label === "invoiceCenter.rail.runs")?.items.map((i) => i.href)).toEqual(["/dashboard/invoicing/runs/monthly"]);
    expect(monthLabel("2026-12-01", "en")).toBe("December 2026");
  });

  it("shows steps, tiles, exceptions and expands a ready row; creates drafts with the month", async () => {
    let created = false;
    map = { ...base, "GET /api/invoices/runs/monthly": () => created ? run({ groups: [], invoices: [inv({ customerId: "cust1", customerName: "Aspen Ridge HOA",
      monthlyContext: { contractName: "x", contracts: [{ seasonLabel: "2025", form: "Chemical", billingType: "Monthly" }], recipientCount: 1, termsLabel: "Net 30" } })] }) : run(),
      "POST /api/invoices/runs/monthly": () => { created = true; return { created: 1, skipped: 0, waiting: 4, errors: [] }; } };
    mount(<MonthlyContractBillingPage />);
    expect(await screen.findByTestId("step-1")).toHaveProperty("dataset.state", "current");
    expect(screen.getByTestId("text-tile-total").textContent).toContain("1,250.00");
    expect(screen.getByTestId("text-tile-attention").textContent).toBe("4");
    expect(screen.getByTestId("exception-p6").textContent).toContain("Already on MA-1031");
    expect(screen.getByTestId("exception-p3").textContent).toContain("Price changed");
    expect(screen.getByTestId("link-customer-p2").getAttribute("href")).toBe("/dashboard/settings/qbo-customers");
    expect(screen.getByTestId("link-contract-p3").getAttribute("href")).toBe("/dashboard/contracts/a1#term-t1");
    expect(screen.getByTestId("text-snow-tm").textContent).toContain("6 time-and-materials");
    expect(screen.getByTestId("status-run-g:cust1:MA").textContent).toBe("Ready");
    expect(screen.getByTestId("row-run-g:cust1:MA").textContent).toContain("2026 · Full service · Monthly");
    fireEvent.click(screen.getByTestId("button-expand-g:cust1:MA"));
    expect(screen.getByTestId("text-run-meta-g:cust1:MA").textContent).toContain("PO PO-77");
    expect(screen.getByTestId("text-run-meta-g:cust1:MA").textContent).toContain("2 billing addresses");
    fireEvent.click(screen.getByTestId("button-create-drafts"));
    await waitFor(() => expect(calls("POST", "/api/invoices/runs/monthly")[0][2]).toEqual({ month: MONTH }));
    expect(await screen.findByTestId("status-run-i:i1")).toHaveProperty("textContent", "Draft");
    expect(screen.getByTestId("row-run-i:i1").textContent).toContain("2025 · Chemical · Monthly");
    expect(screen.getByTestId("text-run-hint").textContent).toContain("Created 1");
  });

  it("clears review and saves categories for unsorted lines in one click", async () => {
    map = { ...base, "GET /api/invoices/runs/monthly": run(), "PATCH /api/contract-center/terms/t1": { ok: true },
      "PUT /api/invoices/runs/monthly/categories": { ok: true } };
    mount(<MonthlyContractBillingPage />);
    fireEvent.click(await screen.findByTestId("button-reviewed-p3"));
    await waitFor(() => expect(calls("PATCH", "/api/contract-center/terms/t1")[0][2]).toEqual({ needsReview: false }));
    fireEvent.click(screen.getByTestId("button-bulk-grounds"));
    await waitFor(() => expect(calls("PUT", "/api/invoices/runs/monthly/categories")[0][2]).toEqual({ components: ["Branch 12", "Branch 14"], category: "grounds_contract" }));
  });

  it("hides owner-only links from billing-tag users", async () => {
    fx.user = { id: "u1", activeCompanyId: "c1", activeRole: "crew_supervisor", activeTags: ["billing"] };
    map = { ...base, "GET /api/invoices/runs/monthly": run() };
    mount(<MonthlyContractBillingPage />);
    await screen.findByTestId("exception-p2");
    expect(screen.queryByTestId("link-customer-p2")).toBeNull();
    expect(screen.queryByTestId("link-contract-p3")).toBeNull();
    map["PATCH /api/contract-center/terms/t1"] = { ok: true };
    fireEvent.click(screen.getByTestId("button-reviewed-p3"));
    await waitFor(() => expect(calls("PATCH", "/api/contract-center/terms/t1")[0][2]).toEqual({ needsReview: false }));
  });

  it("lists per-customer create errors inline and retries", async () => {
    let n = 0;
    map = { ...base, "GET /api/invoices/runs/monthly": run(),
      "POST /api/invoices/runs/monthly": () => (++n === 1 ? { created: 0, skipped: 0, waiting: 0, errors: [{ customerId: "cust1", error: "Customer billing address missing" }] }
        : { created: 1, skipped: 0, waiting: 0, errors: [] }) };
    mount(<MonthlyContractBillingPage />);
    fireEvent.click(await screen.findByTestId("button-create-drafts"));
    const row = await screen.findByTestId("create-error-cust1");
    expect(row.textContent).toContain("Aspen Ridge HOA");
    expect(row.textContent).toContain("Customer billing address missing");
    fireEvent.click(screen.getByTestId("button-retry-create"));
    await waitFor(() => expect(calls("POST", "/api/invoices/runs/monthly")).toHaveLength(2));
    await waitFor(() => expect(screen.queryByTestId("panel-create-errors")).toBeNull());
  });

  it("refetches the run on every mount", async () => {
    map = { ...base, "GET /api/invoices/runs/monthly": run() };
    mount(<MonthlyContractBillingPage />);
    await screen.findByTestId("tile-invoices");
    cleanup();
    mount(<MonthlyContractBillingPage />);
    await screen.findByTestId("tile-invoices");
    await waitFor(() => expect(fx.request.mock.calls.filter((c) => String(c[1]).startsWith("/api/invoices/runs/monthly?")).length).toBe(2));
  });

  it("pushes drafts one at a time, shows the failed row and retries it", async () => {
    let state: Record<string, string> = { i1: "draft", i2: "draft" };
    let fail = true;
    const order: string[] = [];
    map = { ...base,
      "GET /api/invoices/runs/monthly": () => run({ groups: [], exceptions: [], snowTmCount: 0,
        invoices: [inv({ id: "i1", status: state.i1 }), inv({ id: "i2", number: "MA-1048", customerId: "cust3", status: state.i2 })] }),
      "POST /api/invoices/i1/push": (b: unknown) => { order.push(`i1:${JSON.stringify(b)}`); state = { ...state, i1: "issued" }; return inv({ id: "i1", status: "issued" }); },
      "POST /api/invoices/i2/push": () => { order.push("i2"); if (fail) throw new Error('502: {"error":"QBO_UNAVAILABLE"}'); state = { ...state, i2: "issued" }; return inv({ id: "i2", status: "issued" }); },
    };
    mount(<MonthlyContractBillingPage />);
    fireEvent.click(await screen.findByTestId("button-push-all"));
    expect(await screen.findByTestId("error-run-i:i2")).toBeTruthy();
    expect(order).toEqual(['i1:{"acknowledgeWarnings":false}', "i2"]);
    expect(screen.getByTestId("status-run-i:i2").textContent).toBe("Push failed");
    await waitFor(() => expect(screen.getByTestId("status-run-i:i1").textContent).toBe("In QuickBooks"));
    fail = false;
    fireEvent.click(screen.getByTestId("button-retry-i:i2"));
    await waitFor(() => expect(screen.getByTestId("status-run-i:i2").textContent).toBe("In QuickBooks"));
    expect(screen.queryByTestId("error-run-i:i2")).toBeNull();
  });

  it("confirms real recipients before sending and skips uncertain or already-sent invoices", async () => {
    const sentIds: string[] = [];
    const preview = (over: Record<string, unknown>) => ({ subject: "s", html: "", text: "", defaultTo: ["ap@aspen.test"], sender: null,
      attachment: { filename: "a.pdf", size: 1 }, history: [], blocked: null, ...over });
    map = { ...base,
      "GET /api/invoices/runs/monthly": () => run({ groups: [], exceptions: [], snowTmCount: 0, invoices: [
        inv({ id: "i1", status: "issued", deliveryState: sentIds.includes("i1") ? "sent" : "not_sent" }),
        inv({ id: "i2", number: "MA-1048", status: "issued" }),
        inv({ id: "i3", number: "MA-1049", status: "issued", deliveryState: "sent" }),
      ] }),
      "GET /api/invoices/i1/send-preview": preview({}),
      "GET /api/invoices/i2/send-preview": preview({ blocked: "INVOICE_EMAIL_DELIVERY_UNCERTAIN" }),
      "POST /api/invoices/i1/send": (b: unknown) => { sentIds.push("i1"); expect(b).toEqual({ to: ["ap@aspen.test"] }); return { ok: true }; },
    };
    mount(<MonthlyContractBillingPage />);
    expect((await screen.findByTestId("step-3")).dataset.state).toBe("current");
    fireEvent.click(screen.getByTestId("button-send-all"));
    const dialog = await screen.findByTestId("dialog-confirm-send");
    expect(within(dialog).getByTestId("confirm-send-i1").textContent).toContain("ap@aspen.test");
    expect(within(dialog).getByTestId("confirm-send-i2").textContent).toContain("Skipped");
    expect(within(dialog).queryByTestId("confirm-send-i3")).toBeNull();
    expect(calls("POST", "/api/invoices/i1/send")).toHaveLength(0);
    fireEvent.click(within(dialog).getByTestId("button-confirm-send"));
    await waitFor(() => expect(screen.getByTestId("status-run-i:i1").textContent).toBe("Sent"));
    expect(calls("POST", "/api/invoices/i2/send")).toHaveLength(0);
    expect(calls("POST", "/api/invoices/i3/send")).toHaveLength(0);
  });

  it("shows a load error with retry", async () => {
    map = { ...base, "GET /api/invoices/runs/monthly": new Error('500: {"error":"X"}') };
    mount(<MonthlyContractBillingPage />);
    expect(await screen.findByTestId("monthly-error")).toBeTruthy();
    map["GET /api/invoices/runs/monthly"] = run();
    fireEvent.click(screen.getByTestId("button-monthly-retry"));
    expect(await screen.findByTestId("tile-invoices")).toBeTruthy();
  });

  it("shows the To invoice reminder only when the server says so", async () => {
    map = { ...base, "GET /api/invoices/runs/monthly/reminder": { month: "2026-12-01", show: true } };
    mount(<InvoicingHub view="to_invoice" />, "/dashboard/invoicing");
    const banner = await screen.findByTestId("banner-monthly-reminder");
    expect(banner.textContent).toContain("December 2026 contract billing hasn't been run yet");
    expect(screen.getByTestId("link-monthly-run").getAttribute("href")).toBe("/dashboard/invoicing/runs/monthly");
    cleanup(); queryClient.clear();
    map = { ...base, "GET /api/invoices/runs/monthly/reminder": { month: "2026-12-01", show: false } };
    mount(<InvoicingHub view="to_invoice" />, "/dashboard/invoicing");
    await screen.findByTestId("billing-view");
    await waitFor(() => expect(calls("GET", "/api/invoices/runs/monthly/reminder").length).toBeGreaterThan(0));
    expect(screen.queryByTestId("banner-monthly-reminder")).toBeNull();
  });

  it("folds a ready group into the existing draft for the same customer and prefix", () => {
    const r = run({ invoices: [inv({ customerId: "cust1" })] }) as never;
    const rows = buildRows(r);
    expect(rows).toHaveLength(1);
    expect(rows[0].kind).toBe("invoice");
    expect(rows[0].group?.key).toBe("cust1:MA");
    expect(currentStep(r)).toBe(2);
  });
});
