// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import "@/i18n";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import type { ContractDetail } from "@/components/contracts/contractTypes";
import { chargeAmounts, mondaysIn, projectBilling } from "@/components/contracts/billingProjection";

const fx = vi.hoisted(() => ({ api: vi.fn(), toast: vi.fn() }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u1", activeCompanyId: "company", activeRole: "office" } }) }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: (...a: unknown[]) => fx.api(...a) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: fx.toast }) }));
vi.mock("@/components/contracts/contractIntegrity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/contracts/contractIntegrity")>()),
  useContractIntegrity: () => ({ data: { companyDay: "2026-12-15", count: 0, items: [] }, isLoading: false, isError: false, isFetching: false, refetch: () => undefined }),
}));
import { ContractView } from "./ContractPage";

afterEach(() => { cleanup(); fx.api.mockReset(); fx.toast.mockReset(); window.localStorage.clear(); });

const months = Array.from({ length: 24 }, (_, i) => { const t = 2026 * 12 + 9 + i; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}-01`; });
function detail(): ContractDetail {
  const rows = months.flatMap((month, i) => [
    { component: "Grounds maintenance", month, amountCents: 138535, invoice: i === 2 ? { id: "inv1", number: "MA-1012", status: "draft" } : null },
    { component: "Pet waste stations", month, amountCents: 16000, isFee: true, invoice: i === 2 ? { id: "inv1", number: "MA-1012", status: "draft" } : null },
  ]);
  return {
    id: "agreement", customerId: "c", customer: { id: "c", name: "Lake Isle" }, line: "landscape", form: "theirs",
    currentTermId: "t1", renewalDue: false, renewalDraftId: null, companyDay: "2026-12-15",
    terms: [{ id: "t1", line: "landscape", form: "theirs", seasonLabel: "2026–28", startDate: "2026-10-01", endDate: "2028-09-30",
      status: "active", displayStatus: "active", editable: true, allowedMoves: [], snowPricing: null, annualPriceCents: 1662420,
      paymentSchedule: "explicit", durationMonths: 24, contractTotalCents: 3324840,
      scope: [], rates: [], billingMonths: rows, documents: [], history: [] }],
  } as unknown as ContractDetail;
}
function mount(hash = "#term-t1", data = detail()) {
  fx.api.mockImplementation(async (method: string, url: string) => ({ json: async () => (url.endsWith("charge-components") ? ["Gazebo trash can service"] : method === "POST" ? { term: {}, firstChangedMonth: "2027-01-01" } : {}) }));
  const loc = memoryLocation({ path: "/dashboard/contracts/agreement" });
  render(<QueryClientProvider client={new QueryClient()}><Router hook={loc.hook}><ContractView detail={data} initialHash={hash} /></Router></QueryClientProvider>);
}

describe("CI2 billing projection", () => {
  it("counts Mondays and computes even weekly charges", () => {
    expect(mondaysIn("2026-11")).toBe(5); expect(mondaysIn("2027-02")).toBe(4);
    expect(chargeAmounts({ mode: "weekly", units: 1, rateCents: 1500, spread: "even", amountCents: 0 }, ["2027-01"])).toEqual([6500]);
    const p = projectBilling(detail().terms[0], "2026-12-15");
    expect(p.years).toHaveLength(2); expect(p.nextBill?.key).toBe("2027-01"); expect([...p.invoiced]).toEqual(["2026-12"]);
  });
});

describe("CI2 Billing section", () => {
  it("sits between tiles and panels, collapsed by default, and remembers its state", () => {
    mount();
    const section = screen.getByTestId("section-billing");
    expect(section.compareDocumentPosition(screen.getByTestId("grid-panels")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId("tiles-at-a-glance").compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByTestId("panel-billing")).toBeNull();
    expect(screen.getByTestId("text-next-bill").textContent).toContain("$1,545.35");
    const toggle = screen.getByTestId("button-toggle-billing");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(window.localStorage.getItem("hp:contract-billing-open:u1")).toBe("1");
    cleanup(); mount();
    expect(screen.getByTestId("button-toggle-billing").getAttribute("aria-expanded")).toBe("true");
  });
  it("lists every month with invoices, totals and a year switcher", () => {
    mount(); fireEvent.click(screen.getByTestId("button-toggle-billing"));
    expect(screen.getByTestId("link-invoice-2026-12").getAttribute("href")).toBe("/dashboard/invoicing/invoices/inv1");
    expect(screen.getByTestId("cell-invoice-2026-10").textContent).toBe("No CRM invoice");
    expect(screen.getByTestId("cell-invoice-2027-01").textContent).toBe("Not billed yet");
    expect(screen.getByTestId("text-month-total-2027-01").textContent).toBe("$1,545.35");
    fireEvent.click(screen.getByTestId("button-billing-year-1"));
    expect(screen.getByTestId("row-billing-month-2028-09")).toBeTruthy();
    expect(screen.queryByTestId("row-billing-month-2026-10")).toBeNull();
  });
  it("hash #billing-YYYY-MM opens the section", () => {
    mount("#billing-2027-11");
    expect(screen.getByTestId("button-toggle-billing").getAttribute("aria-expanded")).toBe("true");
  });
  it("adds a weekly charge with a live preview and invoiced months disabled", async () => {
    mount();
    fireEvent.click(screen.getByTestId("button-add-charge"));
    const dlg = within(screen.getByTestId("dialog-charge-add"));
    expect((dlg.getByTestId("select-charge-from").querySelector('option[value="2026-12"]') as HTMLOptionElement).disabled).toBe(true);
    fireEvent.change(dlg.getByTestId("input-charge-component"), { target: { value: "Gazebo trash can service" } });
    fireEvent.click(dlg.getByTestId("radio-mode-weekly"));
    fireEvent.change(dlg.getByTestId("input-charge-rate"), { target: { value: "15" } });
    fireEvent.change(dlg.getByTestId("select-charge-from"), { target: { value: "2027-01" } });
    fireEvent.change(dlg.getByTestId("input-charge-reason"), { target: { value: "Board asked for the gazebo can" } });
    expect(dlg.getByTestId("text-charge-each").textContent).toContain("$65.00 a month");
    expect(dlg.getByTestId("text-charge-total").textContent).toContain("21 months");
    fireEvent.click(dlg.getByTestId("button-charge-submit"));
    await waitFor(() => expect(fx.api).toHaveBeenCalledWith("POST", "/api/contract-center/terms/t1/charges", {
      component: "Gazebo trash can service", fee: true, mode: "weekly", units: 1, rateCents: 1500, spread: "even",
      fromMonth: "2027-01-01", throughMonth: "2028-09-01", reason: "Board asked for the gazebo can",
    }, { headers: { "X-Company-Id": "company" } }));
    await waitFor(() => expect(screen.getByTestId("button-toggle-billing").getAttribute("aria-expanded")).toBe("true"));
  });
  it("refuses a range across an invoiced month and an existing line", () => {
    mount();
    fireEvent.click(screen.getByTestId("button-add-charge"));
    const dlg = within(screen.getByTestId("dialog-charge-add"));
    fireEvent.change(dlg.getByTestId("input-charge-component"), { target: { value: "Pet waste stations" } });
    fireEvent.change(dlg.getByTestId("input-charge-flat"), { target: { value: "10" } });
    fireEvent.change(dlg.getByTestId("input-charge-reason"), { target: { value: "Valid reason" } });
    expect(dlg.getByTestId("text-charge-problem").textContent).toContain("already bills");
    expect((dlg.getByTestId("button-charge-submit") as HTMLButtonElement).disabled).toBe(true);
  });
  it("ends a charge from the menu", async () => {
    mount(); fireEvent.click(screen.getByTestId("button-toggle-billing"));
    fireEvent.click(screen.getByTestId("button-charge-menu"));
    fireEvent.click(screen.getByTestId("menu-end-Pet waste stations"));
    const dlg = within(screen.getByTestId("dialog-charge-end"));
    fireEvent.change(dlg.getByTestId("select-charge-from"), { target: { value: "2027-05" } });
    fireEvent.change(dlg.getByTestId("input-charge-reason"), { target: { value: "Stations removed" } });
    fireEvent.click(dlg.getByTestId("button-charge-submit"));
    await waitFor(() => expect(fx.api).toHaveBeenCalledWith("POST", "/api/contract-center/terms/t1/charges/end",
      { component: "Pet waste stations", lastMonth: "2027-05-01", reason: "Stations removed" }, { headers: { "X-Company-Id": "company" } }));
  });
  it("changes an amount with the captured company and preserves server refusals in the dialog", async () => {
    mount(); fireEvent.click(screen.getByTestId("button-toggle-billing"));
    fireEvent.click(screen.getByTestId("button-charge-menu")); fireEvent.click(screen.getByTestId("menu-change-amount"));
    const dlg = within(screen.getByTestId("dialog-charge-change"));
    fireEvent.change(dlg.getByTestId("select-charge-component"), { target: { value: "Pet waste stations" } });
    fireEvent.change(dlg.getByTestId("select-charge-from"), { target: { value: "2027-03" } });
    fireEvent.change(dlg.getByTestId("input-charge-flat"), { target: { value: "80" } });
    fireEvent.change(dlg.getByTestId("input-charge-reason"), { target: { value: "Board requested new amount" } });
    fx.api.mockImplementation(async (method: string) => {
      if (method === "POST") throw new Error("Billed payments cannot be changed or removed.");
      return { json: async () => [] };
    });
    fireEvent.click(dlg.getByTestId("button-charge-submit"));
    await waitFor(() => expect(dlg.getByTestId("error-charge").textContent).toContain("Billed payments"));
    expect(fx.api).toHaveBeenCalledWith("POST", "/api/contract-center/terms/t1/charges/change",
      { component: "Pet waste stations", fromMonth: "2027-03-01", mode: "flat", amountCents: 8000, reason: "Board requested new amount" },
      { headers: { "X-Company-Id": "company" } });
    expect((dlg.getByTestId("input-charge-flat") as HTMLInputElement).value).toBe("80");
  });
  it("selects the anchored contract year and focuses the requested row", async () => {
    mount("#billing-2027-11");
    await waitFor(() => expect(screen.getByTestId("button-billing-year-1").getAttribute("aria-pressed")).toBe("true"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("row-billing-month-2027-11")));
    expect(screen.getByTestId("row-billing-month-2027-11").className).toContain("billing-row-flash");
  });
  it("bar navigation focuses and highlights its row", async () => {
    mount(); fireEvent.click(screen.getByTestId("button-toggle-billing"));
    fireEvent.click(screen.getByTestId("bar-billing-4"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("row-billing-month-2027-02")));
    expect(document.activeElement!.className).toContain("billing-row-flash");
  });
  it("uses immediate scrolling when reduced motion is requested", async () => {
    const originalMatch = window.matchMedia, originalScroll = Element.prototype.scrollIntoView;
    const scroll = vi.fn();
    window.matchMedia = vi.fn().mockReturnValue({ matches: true });
    Element.prototype.scrollIntoView = scroll;
    try {
      mount(); fireEvent.click(screen.getByTestId("button-toggle-billing"));
      fireEvent.click(screen.getByTestId("bar-billing-4"));
      await waitFor(() => expect(scroll).toHaveBeenCalledWith({ behavior: "auto", block: "center" }));
    } finally { window.matchMedia = originalMatch; Element.prototype.scrollIntoView = originalScroll; }
  });
  it("handles unavailable browser storage without preventing editing or collapse", () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    try {
      mount();
      fireEvent.click(screen.getByTestId("button-toggle-billing"));
      expect(screen.getByTestId("button-toggle-billing").getAttribute("aria-expanded")).toBe("true");
      fireEvent.click(screen.getByTestId("button-toggle-billing"));
      fireEvent.click(screen.getByTestId("button-edit-billing"));
      expect(screen.getByTestId("button-toggle-billing").getAttribute("aria-expanded")).toBe("true");
      expect(screen.getByTestId("form-billing")).toBeTruthy();
    } finally { get.mockRestore(); set.mockRestore(); }
  });
  it("does not silently allow an invoiced month inside a range with unbilled endpoints", () => {
    mount(); fireEvent.click(screen.getByTestId("button-add-charge"));
    const dlg = within(screen.getByTestId("dialog-charge-add"));
    fireEvent.change(dlg.getByTestId("input-charge-component"), { target: { value: "New fee" } });
    fireEvent.change(dlg.getByTestId("input-charge-flat"), { target: { value: "20" } });
    fireEvent.change(dlg.getByTestId("select-charge-from"), { target: { value: "2026-11" } });
    fireEvent.change(dlg.getByTestId("select-charge-through"), { target: { value: "2027-01" } });
    fireEvent.change(dlg.getByTestId("input-charge-reason"), { target: { value: "Board requested additional fee" } });
    expect(dlg.getByTestId("text-charge-problem").textContent).toContain("invoiced");
    expect((dlg.getByTestId("button-charge-submit") as HTMLButtonElement).disabled).toBe(true);
    expect(fx.api.mock.calls.filter(c => c[0] === "POST")).toHaveLength(0);
  });
  it("shows both invoice families in a mixed maintenance and snow month", () => {
    const data = detail();
    data.terms[0].billingMonths.push({ component: "Snow", month: "2026-12-01", amountCents: 5000,
      invoice: { id: "sn1", number: "SN-1002", status: "issued" } });
    mount("#billing-2026-12", data);
    expect(screen.getByTestId("cell-invoice-2026-12").textContent).toContain("MA-1012");
    expect(screen.getByTestId("cell-invoice-2026-12").textContent).toContain("SN-1002");
    expect(screen.getAllByTestId("link-invoice-2026-12").map(a => a.getAttribute("href"))).toEqual([
      "/dashboard/invoicing/invoices/inv1", "/dashboard/invoicing/invoices/sn1",
    ]);
  });
  it("previews only existing sparse charge months without creating seasonal gaps", () => {
    const data = detail();
    data.terms[0].billingMonths = [
      { component: "Chemical", month: "2027-03-01", amountCents: 90000 },
      { component: "Chemical", month: "2027-05-01", amountCents: 90000 },
    ];
    mount("#billing-2027-03", data);
    fireEvent.click(screen.getByTestId("button-charge-menu")); fireEvent.click(screen.getByTestId("menu-change-amount"));
    const dlg = within(screen.getByTestId("dialog-charge-change"));
    fireEvent.change(dlg.getByTestId("input-charge-flat"), { target: { value: "100" } });
    expect(dlg.getByTestId("text-charge-total").textContent).toContain("2 months");
    expect(dlg.getByTestId("text-charge-total").textContent).toContain("$200.00");
  });
});
