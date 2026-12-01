// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { ContractView } from "@/pages/ContractPage";
import type { ContractDetail, DetailTerm } from "./contractTypes";
import { correctionHeaders } from "./PastSeasonCorrection";

const fx = vi.hoisted(() => ({ api: vi.fn(), toast: vi.fn() }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "actor", activeCompanyId: "company", accessRole: "admin" } }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: fx.toast }) }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: (...args: unknown[]) => fx.api(...args) }));
vi.mock("@/hooks/useScopeCalendar", () => ({ useScopeCalendar: () => ({ entries: [], isError: false }) }));
const season = (id: string, extra = {}): DetailTerm => ({
  id, seasonLabel: id, line: "landscape", form: "ours", startDate: "2025-11-01", endDate: "2026-10-31",
  status: "renewed", displayStatus: "renewed", editable: false, allowedMoves: ["cancelled"],
  needsReview: false, annualPriceCents: 100, snowPricing: null, scope: [], rates: [], billingMonths: [], documents: [], history: [], ...extra,
});
const detail = (extra = {}): ContractDetail => ({
  id: "agreement", customerId: "customer", customer: { id: "customer", name: "Disposable Customer" },
  line: "landscape", form: "ours", companyDay: "2026-11-25", currentTermId: "old", renewalSourceId: "current",
  renewalDue: false, canCorrectPastSeasons: true, canRecordNonRenewal: true, canUndoNonRenewal: true,
  terms: [season("old"), season("current", { editable: true, status: "signed", displayStatus: "active", startDate: "2026-11-01", endDate: "2027-10-31" })], ...extra,
});
function mount(d = detail()) {
  const loc = memoryLocation({ path: "/dashboard/contracts/agreement" });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const invalidate = vi.spyOn(qc, "invalidateQueries");
  render(<QueryClientProvider client={qc}><Router hook={loc.hook}><ContractView detail={d} initialHash="#term-old" /></Router></QueryClientProvider>);
  return { invalidate };
}
function start(reason = "  Signed PDF / revisión  ") {
  fireEvent.click(screen.getByTestId("button-correct-season"));
  fireEvent.change(screen.getByTestId("input-correction-reason"), { target: { value: reason } });
  fireEvent.click(screen.getByTestId("button-start-correcting"));
}
beforeEach(() => { fx.api.mockReset().mockResolvedValue({ json: async () => ({}) }); fx.toast.mockReset(); history.replaceState(null, "", "/"); });
afterEach(() => cleanup());

describe("past season correction page", () => {
  it.each([
    [true, "signed", "2026-10-31", false, true],
    [true, "active", "2026-10-31", false, true],
    [true, "renewed", "2026-10-31", false, true],
    [false, "renewed", "2026-10-31", false, false],
    [true, "lost", "2026-10-31", false, false],
    [true, "cancelled", "2026-10-31", false, false],
    [true, "signed", "2026-11-25", true, false],
    [true, "sent", "2025-10-31", true, false],
    [true, "draft", "2025-10-31", true, false],
  ])("eligibility capability=%s status=%s end=%s", (capability, status, endDate, editable, shown) => {
    mount(detail({ canCorrectPastSeasons: capability, terms: [season("old", { status, endDate, editable })] }));
    expect(!!screen.queryByTestId("button-correct-season")).toBe(shown);
  });
  it("validates trimmed reason boundaries, cancels without unlocking, then unlocks only the four panels", () => {
    mount();
    expect(screen.queryByTestId("button-edit-details")).toBeNull();
    const statusBefore = !!screen.queryByTestId("button-status-menu"), renewBefore = !!screen.queryByTestId("button-renew-contract");
    fireEvent.click(screen.getByTestId("button-correct-season"));
    for (const reason of ["", "     ", "1234", "x".repeat(501)]) {
      fireEvent.change(screen.getByTestId("input-correction-reason"), { target: { value: reason } });
      expect((screen.getByTestId("button-start-correcting") as HTMLButtonElement).disabled).toBe(true);
    }
    for (const reason of ["  12345  ", "x".repeat(500)]) {
      fireEvent.change(screen.getByTestId("input-correction-reason"), { target: { value: reason } });
      expect((screen.getByTestId("button-start-correcting") as HTMLButtonElement).disabled).toBe(false);
    }
    fireEvent.click(screen.getByText("Cancel", { selector: "button" }));
    expect(screen.queryByTestId("strip-correcting")).toBeNull();
    start();
    expect(screen.getByTestId("strip-correcting").textContent).toContain("Correcting old — reason: Signed PDF / revisión");
    for (const panel of ["details", "billing", "scope", "rates"]) expect(screen.getByTestId(`button-edit-${panel}`)).toBeTruthy();
    expect(!!screen.queryByTestId("button-status-menu")).toBe(statusBefore);
    expect(!!screen.queryByTestId("button-renew-contract")).toBe(renewBefore);
    expect(screen.queryByTestId("button-mark-reviewed")).toBeNull();
  });
  it("saves the target with encoded reason and initiating company, invalidates revenue and exits", async () => {
    const { invalidate } = mount(); start();
    fireEvent.click(screen.getByTestId("button-edit-details"));
    fireEvent.change(screen.getByTestId("input-field-notes"), { target: { value: "Corrected" } });
    fireEvent.click(screen.getByTestId("button-save-details"));
    await waitFor(() => expect(fx.api).toHaveBeenCalledWith("PATCH", "/api/contract-center/terms/old", { notes: "Corrected" },
      { headers: { "X-Company-Id": "company", "X-Contract-Correction-Reason": encodeURIComponent("Signed PDF / revisión") } }));
    await waitFor(() => expect(screen.queryByTestId("strip-correcting")).toBeNull());
    expect(screen.queryByTestId("button-edit-details")).toBeNull();
    const revenuePredicate = invalidate.mock.calls.find(c => c[0]?.predicate)?.[0]?.predicate;
    expect(revenuePredicate?.({ queryKey: ["/api/revenue/contracts"] } as any)).toBe(true);
  });
  it.each(["scope", "rates", "billing"])("saves %s through its existing panel with a correction header", async panel => {
    const old = season("old", {
      scope: [{ serviceKey: "other:fixture", included: true, details: { label: "Fixture" }, quantity: null, unit: null, monthSpread: null }],
      rates: [{ rateKey: "custom_fixture", label: "Fixture labor", unit: "hour", line: "landscape", category: "Labor", priceCents: 7500, priceText: null, minimum: null, sortOrder: 0 }],
      billingMonths: [{ component: "Grounds", month: "2026-10-01", amountCents: 100, isFee: false }],
    });
    mount(detail({ terms: [old] })); start();
    fireEvent.click(screen.getByTestId(`button-edit-${panel}`));
    if (panel === "scope") fireEvent.click(screen.getByTestId("switch-scope-other:fixture"));
    if (panel === "rates") fireEvent.change(screen.getByTestId("input-rate-custom_fixture"), { target: { value: "80" } });
    if (panel === "billing") fireEvent.click(screen.getByTestId("button-remove-line-0"));
    fireEvent.click(screen.getByTestId(`button-save-${panel === "billing" ? "payments" : panel}`));
    await waitFor(() => expect(fx.api.mock.calls.some(c => c[0] === "PUT" && c[1] === `/api/contract-center/terms/old/${panel === "billing" ? "payments" : panel}`)).toBe(true));
    const write = fx.api.mock.calls.find(c => c[0] === "PUT");
    expect(write?.[3]).toEqual({ headers: { "X-Company-Id": "company", "X-Contract-Correction-Reason": encodeURIComponent("Signed PDF / revisión") } });
    await waitFor(() => expect(screen.queryByTestId("strip-correcting")).toBeNull());
  });
  it("keeps reason, draft and existing error/toast path usable after refusal, then retries", async () => {
    mount(); start();
    fireEvent.click(screen.getByTestId("button-edit-details"));
    fireEvent.change(screen.getByTestId("input-field-notes"), { target: { value: "Retry value" } });
    fx.api.mockRejectedValueOnce(new Error("409: Old would overlap Next."));
    fireEvent.click(screen.getByTestId("button-save-details"));
    await waitFor(() => expect(fx.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Some changes were not saved" })));
    expect(screen.getByTestId("strip-correcting")).toBeTruthy();
    expect((screen.getByTestId("input-field-notes") as HTMLInputElement).value).toBe("Retry value");
    fireEvent.click(screen.getByTestId("button-save-details"));
    await waitFor(() => expect(screen.queryByTestId("strip-correcting")).toBeNull());
    const writes = fx.api.mock.calls.filter(c => c[0] === "PATCH");
    expect(writes).toHaveLength(2);
    expect(writes[0][3]).toEqual(writes[1][3]);
  });
  it.each(["done", "cancel", "switch"])("guards dirty %s and clears correction only after deliberate discard", async action => {
    mount(); start(); fireEvent.click(screen.getByTestId("button-edit-details"));
    fireEvent.change(screen.getByTestId("input-field-notes"), { target: { value: "Unsaved" } });
    const exit = () => {
      if (action === "done") fireEvent.click(screen.getByTestId("button-correction-done"));
      else if (action === "cancel") fireEvent.click(screen.getByTestId("button-cancel-details"));
      else { fireEvent.click(screen.getByTestId("button-season-selector")); fireEvent.click(screen.getByTestId("chip-term-current")); }
    };
    exit();
    expect(screen.getByTestId("bar-discard")).toBeTruthy();
    fireEvent.click(screen.getByTestId("button-keep-editing"));
    expect(screen.getByTestId("strip-correcting")).toBeTruthy();
    exit(); fireEvent.click(screen.getByTestId("button-discard"));
    await waitFor(() => expect(screen.queryByTestId("strip-correcting")).toBeNull());
    expect(fx.api.mock.calls.filter(c => c[0] !== "GET")).toHaveLength(0);
  });
  it("clears on clean Done, cancel and season change; ordinary saves never inherit the header", async () => {
    mount(); start();
    fireEvent.click(screen.getByTestId("button-correction-done"));
    expect(screen.queryByTestId("strip-correcting")).toBeNull();
    start(); fireEvent.click(screen.getByTestId("button-edit-details"));
    fireEvent.click(screen.getByTestId("button-cancel-details"));
    expect(screen.queryByTestId("strip-correcting")).toBeNull();
    start(); fireEvent.click(screen.getByTestId("button-season-selector")); fireEvent.click(screen.getByTestId("chip-term-current"));
    await waitFor(() => expect(screen.queryByTestId("strip-correcting")).toBeNull());
    fireEvent.click(screen.getByTestId("button-edit-details"));
    fireEvent.change(screen.getByTestId("input-field-notes"), { target: { value: "Ordinary" } });
    fireEvent.click(screen.getByTestId("button-save-details"));
    await waitFor(() => expect(fx.api).toHaveBeenCalledWith("PATCH", "/api/contract-center/terms/current", { notes: "Ordinary" }, { headers: { "X-Company-Id": "company" } }));
  });
  it("allowlists exact target, company, methods and endpoints only", () => {
    const c = { termId: "old", companyId: "company", reason: "Signed reason" }, base = "/api/contract-center/terms/old";
    for (const [method, url] of [["PATCH", base], ...["scope", "rates", "payments"].map(p => ["PUT", `${base}/${p}`])])
      expect(correctionHeaders(c, "company", "old", method, url)).toEqual({ "X-Contract-Correction-Reason": encodeURIComponent(c.reason) });
    for (const [method, url] of [["GET", base], ["POST", `${base}/status`], ["POST", `${base}/non-renewal`], ["POST", `${base}/documents`], ["POST", "/api/contract-center/contracts/agreement/renew"], ["PUT", `${base}/scope?x=1`], ["PATCH", `${base}-other`]])
      expect(correctionHeaders(c, "company", "old", method, url)).toEqual({});
    expect(correctionHeaders(c, "other", "old", "PATCH", base)).toEqual({});
    expect(correctionHeaders(c, "company", "other", "PATCH", base)).toEqual({});
    expect(correctionHeaders(null, "company", "old", "PATCH", base)).toEqual({});
  });
});
