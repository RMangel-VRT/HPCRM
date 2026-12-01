// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import type { ContractDetail, DetailTerm } from "./contractTypes";
import type { IntegrityResponse } from "./contractIntegrity";
import { IntegrityBanner, IntegrityGroup } from "./IntegrityPanel";
import { ContractView } from "@/pages/ContractPage";

const fx = vi.hoisted(() => ({ api: vi.fn(), toast: vi.fn(), role: "office" }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u1", activeCompanyId: "company", activeRole: fx.role } }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: fx.toast }) }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: (...args: unknown[]) => fx.api(...args) }));
vi.mock("@/components/ui/select", () => ({
  Select: ({ children, value, onValueChange }: any) => <select data-testid="reason-select" value={value} onChange={e => onValueChange(e.target.value)}>{children}</select>,
  SelectTrigger: () => null, SelectValue: () => null,
  SelectContent: ({ children }: any) => <>{children}</>,
  SelectItem: ({ children, value }: any) => <option value={value}>{children}</option>,
}));

const findings: IntegrityResponse = { companyDay: "2026-11-30", count: 2, items: [
  { id: "f1", kind: "worked_excluded", agreementId: "ag1", termId: "t1", customerId: "c1", customerName: "Tanglewood", seasonLabel: "2026", startDate: "2026-03-01", endDate: "2026-11-30" },
  { id: "f2", kind: "outside_window", agreementId: "ag2", termId: "t2", customerId: "c2", customerName: "Twin Shores", seasonLabel: "2025-26", startDate: "2025-11-01", endDate: "2026-02-28", component: "Maintenance", month: "2026-04-01", excluded: true },
] };
const season = (id: string, o: Partial<DetailTerm> = {}): DetailTerm => ({
  id, seasonLabel: id, line: "landscape", form: "ours", startDate: "2026-03-01", endDate: "2026-11-30",
  status: "active", displayStatus: "active", needsReview: false, annualPriceCents: 120000, snowPricing: null,
  editable: true, allowedMoves: [], scope: [], rates: [], billingMonths: [], documents: [], history: [], ...o,
});
const detail = (t: DetailTerm, extra: Partial<ContractDetail> = {}): ContractDetail => ({
  id: "agreement", customerId: "customer", customer: { id: "customer", name: "Hunters Glen" }, line: "landscape", form: "ours",
  currentTermId: t.id, renewalSourceId: t.id, companyDay: "2026-09-15", otherOpenLines: 0, terms: [t], ...extra,
});
function mount(node: React.ReactNode) {
  const loc = memoryLocation({ path: "/dashboard/contracts/agreement" });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(<QueryClientProvider client={qc}><Router hook={loc.hook}>{node}</Router></QueryClientProvider>);
}
const ok = (body: unknown) => ({ json: async () => body });
beforeEach(() => { fx.api.mockReset(); fx.toast.mockReset(); fx.role = "office"; fx.api.mockResolvedValue(ok({ companyDay: "2026-09-15", count: 0, items: [] })); });
afterEach(() => cleanup());

describe("CI1 integrity UI", () => {
  it("lists billing schedule problems with season links and required copy", () => {
    mount(<IntegrityGroup query={{ data: findings, isLoading: false, isError: false, refetch: vi.fn() }} />);
    expect(screen.getByText("Billing schedule problems")).toBeTruthy();
    expect(screen.getByText(/Worked season excluded from billing — use End season early or correct the status/)).toBeTruthy();
    expect(screen.getByTestId("link-integrity-f2").getAttribute("href")).toBe("/dashboard/contracts/ag2#term-t2");
    expect(screen.getByTestId("text-integrity-detail-f2").textContent).toContain("Excluded from billing");
  });
  it("shows the monthly banner only when problems exist", () => {
    mount(<><IntegrityBanner data={findings} /><IntegrityBanner data={{ ...findings, count: 0, items: [] }} /></>);
    expect(screen.getAllByTestId("banner-integrity")).toHaveLength(1);
    expect(screen.getByText("2 contract schedule problems — review before running")).toBeTruthy();
  });
});

describe("CI1 monthly banner failure", () => {
  it("shows unavailable with retry instead of implying no problems", () => {
    const onRetry = vi.fn();
    mount(<IntegrityBanner isError onRetry={onRetry} />);
    expect(screen.queryByTestId("banner-integrity")).toBeNull();
    expect(screen.getByTestId("text-integrity-unavailable").textContent).toMatch(/unavailable/);
    fireEvent.click(screen.getByTestId("button-retry-integrity-banner"));
    expect(onRetry).toHaveBeenCalled();
  });
  it("loads the monthly page banner error with company scope", async () => {
    fx.api.mockImplementation(async (_m: string, url: string) => {
      if (url.startsWith("/api/contract-center/integrity")) throw new Error("500: boom");
      return ok({});
    });
    const { useContractIntegrity } = await import("./contractIntegrity");
    function Probe() { const q = useContractIntegrity("company", "u1"); return <IntegrityBanner data={q.data} isError={q.isError} onRetry={() => void q.refetch()} />; }
    mount(<Probe />);
    await screen.findByTestId("banner-integrity-error");
    expect(fx.api).toHaveBeenCalledWith("GET", "/api/contract-center/integrity", undefined, expect.objectContaining({ headers: { "X-Company-Id": "company" } }));
  });
  it("does not fetch without both company and user", async () => {
    const { useContractIntegrity } = await import("./contractIntegrity");
    function Probe() { useContractIntegrity("company", ""); useContractIntegrity("", "u1"); return null; }
    mount(<Probe />);
    expect(fx.api).not.toHaveBeenCalledWith("GET", "/api/contract-center/integrity", expect.anything(), expect.anything());
  });
  it("labels ended_early in both languages", async () => {
    const i18n = (await import("@/i18n")).default;
    expect(i18n.t("rfpContracts.status.ended_early", { lng: "en" })).toBe("Ended early");
    expect(i18n.t("rfpContracts.status.ended_early", { lng: "es" })).toBe("Terminado antes");
    expect(i18n.t("contractIntegrity.unavailable", { lng: "es" })).not.toBe("contractIntegrity.unavailable");
  });
});

describe("CI1 end season early", () => {
  it("posts end-early with the captured company and warns about removed rows", async () => {
    mount(<ContractView detail={detail(season("t1", { canEndEarly: true }))} initialHash="" />);
    fireEvent.click(screen.getByTestId("button-season-actions"));
    fireEvent.click(screen.getByTestId("button-end-early"));
    expect(screen.getByTestId("text-end-early-warning").textContent).toMatch(/re-entered/);
    fireEvent.change(screen.getByTestId("input-end-early-date"), { target: { value: "2026-11-30" } });
    fireEvent.change(screen.getByTestId("reason-select"), { target: { value: "competitor" } });
    fireEvent.click(screen.getByTestId("button-confirm-end-early"));
    expect(screen.getByTestId("error-end-early-date")).toBeTruthy();
    fireEvent.change(screen.getByTestId("input-end-early-date"), { target: { value: "2026-09-30" } });
    fireEvent.click(screen.getByTestId("button-confirm-end-early"));
    await waitFor(() => expect(fx.api).toHaveBeenCalledWith("POST", "/api/contract-center/terms/t1/end-early",
      { lastServiceDate: "2026-09-30", reason: "competitor", competitor: null, note: null, deactivateCustomer: true },
      { headers: { "X-Company-Id": "company" } }));
  });
  it("hides end early from non-owner roles even when the server allows it", () => {
    fx.role = "crew";
    mount(<ContractView detail={detail(season("t1", { canEndEarly: true }))} initialHash="" />);
    expect(screen.queryByTestId("button-end-early")).toBeNull();
  });
  it("shows Ended early, its own undo, and never the ordinary non-renewal undo", async () => {
    const t = season("t1", { displayStatus: "ended_early", endDate: "2026-09-30", endedEarlyOn: "2026-09-30", endedEarlyReason: "competitor",
      canUndoEndEarly: true, nonRenewalOn: "2026-09-15", nonRenewalReason: "competitor" });
    mount(<ContractView detail={detail(t, { canUndoNonRenewal: true, notRenewing: true })} initialHash="" />);
    expect(screen.getAllByText("Ended early").length).toBeGreaterThan(0);
    expect(screen.queryByTestId("button-undo-not-renewing")).toBeNull();
    fireEvent.click(screen.getByTestId("button-undo-end-early"));
    await waitFor(() => expect(fx.api).toHaveBeenCalledWith("DELETE", "/api/contract-center/terms/t1/end-early", undefined, { headers: { "X-Company-Id": "company" } }));
  });
  it("labels excluded rows as outside the season and keeps them out of the summary", () => {
    const t = season("t1", { startDate: "2025-11-01", endDate: "2026-02-28", billingMonths: [
      { component: "Maintenance", month: "2026-01-01", amountCents: 164500 },
      { component: "Maintenance", month: "2026-04-01", amountCents: 164500, outsideSeason: true, excludedFromBilling: true },
    ] });
    mount(<ContractView detail={detail(t)} initialHash="" />);
    expect(screen.getByTestId("row-outside-Maintenance-2026-04-01").textContent).toContain("Outside this season — not billed");
  });
});

describe("CI1 restore missing pattern payments after end-early undo", () => {
  const pattern = [{ component: "Maintenance", months: Array.from({ length: 12 }, (_, i) => ({ month: i + 1, amountCents: 167000 })) },
    { component: "Fuel fee", fee: true, months: [{ month: 4, amountCents: 2500 }] }];
  const worked = ["2026-03-01", "2026-04-01", "2026-05-01", "2026-06-01", "2026-07-01", "2026-08-01", "2026-09-01"];
  const rows = [...worked.map(month => ({ component: "Maintenance", month, amountCents: 167000 })),
    { component: "Fuel fee", month: "2026-04-01", amountCents: 2500, isFee: true }];
  it("requires confirmation, then PUTs the unchanged full pattern with the company header", async () => {
    const ended = season("t1", { displayStatus: "ended_early", endDate: "2026-09-30", endedEarlyOn: "2026-09-30", endedEarlyReason: "price",
      canUndoEndEarly: true, paymentSchedule: "pattern", paymentPattern: pattern, billingMonths: rows });
    const { rerender } = render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Router hook={memoryLocation({ path: "/dashboard/contracts/agreement" }).hook}><ContractView detail={detail(ended)} initialHash="" /></Router></QueryClientProvider>);
    expect(screen.queryByTestId("button-restore-pattern")).toBeNull();
    fireEvent.click(screen.getByTestId("button-undo-end-early"));
    await waitFor(() => expect(fx.api).toHaveBeenCalledWith("DELETE", "/api/contract-center/terms/t1/end-early", undefined, { headers: { "X-Company-Id": "company" } }));
    // Server reply after undo: original end date back, removed Oct–Nov rows stay removed.
    const undone = season("t1", { endDate: "2026-11-30", paymentSchedule: "pattern", paymentPattern: pattern, billingMonths: rows, canEndEarly: true });
    rerender(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Router hook={memoryLocation({ path: "/dashboard/contracts/agreement" }).hook}><ContractView detail={detail(undone)} initialHash="" /></Router></QueryClientProvider>);
    expect(screen.getByTestId("text-restore-missing").textContent).toContain("2 months");
    fx.api.mockClear();
    fireEvent.click(screen.getByTestId("button-restore-pattern"));
    expect(screen.getByTestId("dialog-restore-pattern").textContent).toMatch(/annual price and fees do not change/);
    expect(fx.api.mock.calls.filter(c => c[0] !== "GET")).toEqual([]);
    fireEvent.click(screen.getByTestId("button-confirm-restore-pattern"));
    await waitFor(() => expect(fx.api).toHaveBeenCalledWith("PUT", "/api/contract-center/terms/t1/payments", [
      { component: "Maintenance", months: pattern[0].months },
      { component: "Fuel fee", months: [{ month: 4, amountCents: 2500 }], fee: true },
    ], { headers: { "X-Company-Id": "company" } }));
  });
  it("shows the server's billed-row refusal and keeps the dialog open", async () => {
    fx.api.mockImplementation(async (m: string) => { if (m === "PUT") throw new Error("409: Billed payments cannot be changed or removed"); return ok({ count: 0, items: [] }); });
    const t = season("t1", { paymentSchedule: "pattern", paymentPattern: pattern, billingMonths: rows });
    mount(<ContractView detail={detail(t)} initialHash="" />);
    fireEvent.click(screen.getByTestId("button-restore-pattern"));
    fireEvent.click(screen.getByTestId("button-confirm-restore-pattern"));
    expect((await screen.findByTestId("error-restore-pattern")).textContent).toMatch(/Billed payments/);
  });
});
