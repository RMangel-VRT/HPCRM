// @vitest-environment jsdom
/** MB1: missed contract billing on the monthly page, To invoice, side menu and contract page, in both languages. */
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import type { ContractDetail } from "@/components/contracts/contractTypes";

const fx = vi.hoisted(() => ({
  user: { id: "u1", activeCompanyId: "c1", activeRole: "office", activeTags: [] as string[] },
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
vi.mock("@/components/contracts/contractIntegrity", async (orig) => ({
  ...(await orig<typeof import("@/components/contracts/contractIntegrity")>()),
  useContractIntegrity: () => ({ data: { companyDay: "2026-12-15", count: 0, items: [] }, isLoading: false, isError: false, isFetching: false, refetch: () => undefined }),
}));

import i18n from "@/i18n";
import { queryClient } from "@/lib/queryClient";
import { invoiceErrorMessage, monthlyRunKeys, storeInvoiceDetail, type InvoiceDetailDto } from "@/lib/invoices";
import { TooltipProvider } from "@/components/ui/tooltip";
import MonthlyContractBillingPage, { buildRows } from "./MonthlyContractBilling";
import { InvoicingHub } from "./InvoicingHub";
import { ContractView } from "./ContractPage";

const source = (over: Record<string, unknown> = {}) => ({ paymentId: "p1", termId: "t1", agreementId: "a1", customerId: "cust1",
  customerName: "Aspen Ridge HOA", seasonLabel: "2027", form: "ours", billingType: "equal_monthly", component: "Contract", isFee: false,
  amountCents: 125000, po: null, reviewNote: null, ...over });
const ready = (over: Record<string, unknown> = {}) => ({ customerId: "cust1", customerName: "Aspen Ridge HOA", prefix: "MA",
  amountCents: 2500, components: ["Late fee"], issuedInvoiceNumber: "MA-1012", ...over });
const unbilled = () => ({ billingStartMonth: "2026-09-01", count: 4, months: [
  { month: "2026-10-01", notRun: false, ready: [ready()], blocked: [
    { ...source({ paymentId: "d", customerName: "Elm Court" }), reasons: ["renewal_draft"] },
    { ...source({ paymentId: "s", customerName: "Oak Way" }), reasons: ["unsigned"] }] },
  { month: "2027-01-01", notRun: true, ready: Array.from({ length: 28 }, (_, i) => ready({ customerId: `c${i}` })), blocked: [] },
] });
const run = (month: string, over: Record<string, unknown> = {}) => ({ month, period: month, groups: [], invoices: [], exceptions: [], snowTmCount: 0,
  billingStartMonth: "2026-09-01", beforeBillingStart: false,
  totals: { invoiceCount: 0, maCount: 0, snCount: 0, amountCents: 0, needsAttention: 0 }, ...over });

let map: Record<string, unknown>;
const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { "Content-Type": "application/json" } });
const UNBILLED = "GET /api/invoices/runs/monthly/unbilled";
beforeEach(() => {
  queryClient.clear();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-10T18:00:00Z")); // next month is February 2027
  map = { "GET /api/invoices/feature": { enabled: true }, "GET /api/invoices": [], "GET /api/pending-invoices": [],
    [UNBILLED]: unbilled(), "GET /api/invoices/runs/monthly/reminder": { month: "2027-02-01", show: false } };
  fx.request.mockReset();
  fx.request.mockImplementation(async (m: string, u: string) => {
    const [path, query] = u.split("?");
    const key = `${m} ${path}`;
    if (key === "GET /api/invoices/runs/monthly" && !(key in map)) return json(run(new URLSearchParams(query).get("month")!));
    if (!(key in map)) throw new Error('404: {"error":"NOT_MOCKED"}');
    const v = map[key];
    if (v instanceof Error) throw v;
    return json(typeof v === "function" ? (v as (url: string) => unknown)(u) : v);
  });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });
function mount(el: React.ReactNode, path = "/dashboard/invoicing/runs/monthly") {
  const location = memoryLocation({ path, record: true });
  render(<QueryClientProvider client={queryClient}><TooltipProvider><Router hook={location.hook}>{el}</Router></TooltipProvider></QueryClientProvider>);
  return location;
}
const text = (id: string) => screen.getByTestId(id).textContent ?? "";
const requested = (url: string) => fx.request.mock.calls.some(c => c[1] === url);

const copy = {
  en: { title: "Contract billing not on an invoice", open: "Open October 2026", notRun: "January 2027 hasn't been run. 28 invoices are ready.",
    sent: "MA-1012 already went out. This bills on its own invoice.", draft: "Renewal is still a draft. Not billed until it's signed.",
    failed: "Couldn't check for contract billing", retry: "Try again",
    before: "Contract billing in the CRM started September 2026. Earlier months were billed outside the CRM.",
    banner: "4 contract bills aren't on an invoice", only: "January 2027 contract billing hasn't been run yet.",
    badges: ["Not invoiced", "Before CRM billing", "No CRM invoice"], error: "before contract billing started" },
  es: { title: "Facturación de contratos sin factura", open: "Abrir octubre de 2026", notRun: "La corrida de enero de 2027 no se ha hecho. 28 facturas están listas.",
    sent: "MA-1012 ya salió. Esto se factura en su propia factura.", draft: "La renovación sigue en borrador. No se factura hasta que se firme.",
    failed: "No se pudo revisar la facturación", retry: "Intentar de nuevo",
    before: "La facturación de contratos en el CRM comenzó en septiembre de 2026. Los meses anteriores se facturaron fuera del CRM.",
    banner: "4 cobros de contrato no están en una factura", only: "La facturación de contratos de enero de 2027 aún no se ha corrido.",
    badges: ["Sin facturar", "Antes de facturar en el CRM", "Sin factura en el CRM"], error: "anterior al inicio" },
};

describe.each(["en", "es"] as const)("MB1 screens in %s", (lang) => {
  const c = copy[lang];
  beforeEach(async () => { await i18n.changeLanguage(lang); });

  it("lists missed months above the steps, badges the side menu and opens a month", async () => {
    mount(<MonthlyContractBillingPage />);
    const panel = await screen.findByTestId("panel-unbilled");
    expect(panel.textContent).toContain(c.title);
    expect(panel.compareDocumentPosition(await screen.findByTestId("list-run-steps")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(text("unbilled-ready-cust1-MA")).toContain("Late fee");
    expect(text("unbilled-ready-cust1-MA")).toContain(c.sent);
    expect(text("unbilled-blocked-d")).toContain(c.draft);
    expect(screen.getByTestId("link-unbilled-contract-d").getAttribute("href")).toBe("/dashboard/contracts/a1#term-t1");
    expect(screen.getByTestId("link-unbilled-contract-s")).toBeTruthy();
    expect(text("unbilled-not-run-2027-01-01")).toBe(c.notRun);
    expect(within(screen.getByTestId("rail-monthly_run")).getByText("4")).toBeTruthy();
    expect(screen.getByTestId("button-open-month-2026-10-01").textContent).toBe(c.open);
    fireEvent.click(screen.getByTestId("button-open-month-2026-10-01"));
    await waitFor(() => expect(requested("/api/invoices/runs/monthly?month=2026-10-01")).toBe(true));
  });

  it("shows a load error with retry, never an empty result", async () => {
    map[UNBILLED] = new Error('500: {"error":"INTERNAL_ERROR"}');
    mount(<MonthlyContractBillingPage />);
    const error = await screen.findByTestId("unbilled-error");
    expect(error.textContent).toContain(c.failed);
    expect(screen.getByTestId("button-unbilled-retry").textContent).toBe(c.retry);
    map[UNBILLED] = unbilled();
    fireEvent.click(screen.getByTestId("button-unbilled-retry"));
    expect(await screen.findByTestId("panel-unbilled")).toBeTruthy();
    expect(screen.queryByTestId("unbilled-error")).toBeNull();
  });

  it("selects the ?month= link and explains a month before the start", async () => {
    const group = { key: "cust1:MA", customerId: "cust1", customerName: "Aspen", prefix: "MA", lines: [{ ...source(), category: "grounds_contract" }],
      amountCents: 1, poNumber: null, memo: null, contractName: "x", recipientCount: 0, termsLabel: null };
    map["GET /api/invoices/runs/monthly"] = run("2026-08-01", { beforeBillingStart: true, groups: [group] });
    mount(<MonthlyContractBillingPage />, "/dashboard/invoicing/runs/monthly?month=2026-08-01");
    expect((await screen.findByTestId("banner-before-billing-start")).textContent).toContain(c.before);
    expect(requested("/api/invoices/runs/monthly?month=2026-08-01")).toBe(true);
    expect(screen.queryByTestId("button-create-drafts")).toBeNull();
    expect(text("select-run-month")).toContain("2026");
    expect(invoiceErrorMessage(new Error('409: {"error":"BEFORE_BILLING_START"}'), i18n.t)).toContain(c.error);
  });

  it("shows one To invoice banner linking to the oldest month", async () => {
    map["GET /api/invoices/runs/monthly/reminder"] = { month: "2027-02-01", show: true };
    mount(<InvoicingHub view="to_invoice" />, "/dashboard/invoicing");
    const banner = await screen.findByTestId("banner-unbilled");
    expect(banner.textContent).toContain(c.banner);
    expect(screen.getByTestId("link-unbilled").getAttribute("href")).toBe("/dashboard/invoicing/runs/monthly?month=2026-10-01");
    expect(await screen.findByTestId("banner-monthly-reminder")).toBeTruthy();
  });

  it("words a lone month that wasn't run plainly, without a second banner for it", async () => {
    map[UNBILLED] = { billingStartMonth: "2026-09-01", count: 1, months: [unbilled().months[1]] };
    map["GET /api/invoices/runs/monthly/reminder"] = { month: "2027-01-01", show: true };
    mount(<InvoicingHub view="to_invoice" />, "/dashboard/invoicing");
    expect((await screen.findByTestId("banner-unbilled")).textContent).toContain(c.only);
    await waitFor(() => expect(requested("/api/invoices/runs/monthly/reminder")).toBe(true));
    expect(screen.queryByTestId("banner-monthly-reminder")).toBeNull();
  });

  it("marks contract months as missed, before CRM billing or not invoiced", () => {
    const rows = ["2026-10-01", "2026-11-01", "2027-01-01"].map(month => ({ component: "Grounds maintenance", month, amountCents: 1000, invoice: null }));
    const detail = (start: string | null, term: Record<string, unknown> = {}) => ({
      id: "agreement", customerId: "c", customer: { id: "c", name: "Lake" }, line: "landscape", form: "ours", currentTermId: "t1",
      renewalDue: false, renewalDraftId: null, companyDay: "2026-12-15", billingStartMonth: start,
      terms: [{ id: "t1", line: "landscape", form: "ours", seasonLabel: "2026", startDate: "2026-10-01", endDate: "2027-09-30", status: "active",
        displayStatus: "active", editable: true, allowedMoves: [], snowPricing: null, annualPriceCents: 12000, paymentSchedule: "explicit",
        scope: [], rates: [], billingMonths: rows, documents: [], history: [], ...term }],
    }) as unknown as ContractDetail;
    const badges = (data: ContractDetail) => {
      mount(<ContractView detail={data} initialHash="#billing-2026-10" />, "/dashboard/contracts/agreement");
      const found = ["2026-10", "2026-11", "2027-01"].map(m => text(`cell-invoice-${m}`));
      cleanup();
      return found;
    };
    const [missed, before, none] = c.badges;
    const future = lang === "en" ? "Not billed yet" : "Aún no facturado";
    expect(badges(detail("2026-11-01"))).toEqual([before, missed, future]);
    expect(badges(detail(null))).toEqual([none, none, future]);
    expect(badges(detail("2026-10-01", { status: "sent", displayStatus: "sent" }))).toEqual([none, none, future]);
    expect(badges(detail("2026-10-01", { line: "snow", snowPricing: "time_and_materials" }))).toEqual([none, none, future]);
  });
});

describe("MB1 folding and refresh", () => {
  it("never folds a ready group into a revision draft", () => {
    const rows = buildRows({ groups: [{ key: "cust1:MA", customerId: "cust1", prefix: "MA" }],
      invoices: [{ id: "r1", customerId: "cust1", invoicePrefix: "MA", status: "draft", supersedesInvoiceId: "i1" }] } as never);
    expect(rows.map(r => r.kind)).toEqual(["invoice", "group"]);
    expect(rows[0].group).toBeUndefined();
  });
  it("invalidates the unbilled check after an invoice is cancelled or voided", () => {
    for (const status of ["cancelled", "void"]) {
      const key = monthlyRunKeys.unbilled("c1", "u1");
      queryClient.setQueryData(key, unbilled());
      storeInvoiceDetail("c1", "u1", { id: "i1", status } as InvoiceDetailDto);
      expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
    }
  });
});
