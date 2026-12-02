// @vitest-environment jsdom
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const fx = vi.hoisted(() => ({
  user: { id: "u1", activeCompanyId: "c1", activeRole: "office", activeTags: [] as string[], email: "randy@highplains.test" } as Record<string, unknown>,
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
import MonthlyContractBillingPage, { currentStep } from "./MonthlyContractBilling";
import { runPool, parseTestRecipients, isAmbiguousSendFailure } from "@/components/invoices/monthlySend/sendModel";
import { nextMonthStart } from "@/lib/invoices";
import { unsavedGuard } from "@/lib/unsavedGuard";

const T = "2026-11-24T22:10:00.000Z";
const MONTH = nextMonthStart();
function inv(over: Record<string, unknown> = {}) {
  return { id: "i1", companyId: "c1", customerId: "cust1", invoicePrefix: "MA", invoiceSeq: 1001, revision: 0, kind: "monthly", periodMonth: MONTH,
    title: "contract billing", status: "issued", qboState: "pushed", deliveryState: "not_sent", paymentState: "unpaid", txnDate: MONTH, dueDate: null,
    termsLabel: null, poNumber: null, memo: null, billToSnapshot: null, workLocationSnapshot: null, subtotalCents: 50000, workLocationLabel: null,
    workLocationDescription: null, laborDiscountKind: null, laborDiscountValue: null, laborDiscountLabel: null, totalDiscountKind: null, totalDiscountValue: null,
    totalDiscountLabel: null, laborDiscountCents: 0, totalDiscountCents: 0, preTaxTotalCents: 50000, taxCents: null, totalCents: 50000, balanceCents: null,
    qboInvoiceId: null, qboSyncToken: null, qboDocNumber: null, qboLastSyncedAt: null, supersedesInvoiceId: null, pdfObjectKey: null, sourceSummary: "Contract",
    createdById: null, issuedById: null, issuedAt: T, cancelledAt: null, cancelReason: null, createdAt: T, updatedAt: T,
    number: "MA-1001", customerName: "Aspen Ridge HOA", lineCount: 1, unpricedCount: 0, pushReadiness: { ready: true, problems: [], warnings: [] },
    lines: [], propertyAddress: "", ...over };
}
function run(invoices: unknown[], over: Record<string, unknown> = {}) {
  return { month: MONTH, period: "", groups: [], invoices, snowTmCount: 0, exceptions: [],
    totals: { invoiceCount: invoices.length, maCount: invoices.length, snCount: 0, amountCents: 0, needsAttention: 0 }, ...over };
}
function srow(over: Record<string, unknown> = {}) {
  return { id: "i1", number: "MA-1001", customerId: "cust1", customerName: "Aspen Ridge HOA", amountCents: 125000, contractName: "2026–28 contract",
    defaultTo: ["ap@aspen.test"], billingCustomerId: "cust1", billingCustomerName: "Aspen Ridge HOA", sendMonthlyStatement: false,
    deliveryState: "not_sent", lastSentAt: null, blocked: null, lastError: null, ...over };
}

let map: Record<string, unknown>;
const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { "Content-Type": "application/json" } });
beforeEach(async () => {
  queryClient.clear();
  unsavedGuard.setDirty(false);
  fx.request.mockReset();
  fx.request.mockImplementation(async (m: string, u: string, b: unknown) => {
    const key = `${m} ${u.split("?")[0]}`;
    if (!(key in map)) throw new Error(`404: {"error":"NOT_MOCKED","key":"${key}"}`);
    const v = map[key];
    if (v instanceof Error) throw v;
    return json(typeof v === "function" ? await (v as (x: unknown) => unknown)(b) : v);
  });
  await i18n.changeLanguage("en");
});
afterEach(cleanup);
const base = { "GET /api/invoices/feature": { enabled: true }, "GET /api/invoices": [], "GET /api/pending-invoices": [], "GET /api/invoices/payments/status": { lastCheckedAt: null, running: false } };
function mount() {
  const { hook } = memoryLocation({ path: "/dashboard/invoicing/runs/monthly" });
  return render(<QueryClientProvider client={queryClient}><TooltipProvider><Router hook={hook}><MonthlyContractBillingPage /><Toaster /></Router></TooltipProvider></QueryClientProvider>);
}
const calls = (m: string, u: string) => fx.request.mock.calls.filter((c) => c[0] === m && c[1] === u);
const runGets = () => fx.request.mock.calls.filter((c) => c[0] === "GET" && /^\/api\/invoices\/runs\/monthly\?/.test(String(c[1]))).length;
const listGets = () => fx.request.mock.calls.filter((c) => c[0] === "GET" && String(c[1]).startsWith("/api/invoices/runs/monthly/send-list?")).length;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

describe("IC17 model", () => {
  it("treats generic coded 5xx and missing responses as uncertain, not definitive rejection", () => {
    expect(isAmbiguousSendFailure(500, "INTERNAL_ERROR")).toBe(true);
    expect(isAmbiguousSendFailure(502, "UNRECOGNIZED_PROVIDER_ERROR")).toBe(true);
    expect(isAmbiguousSendFailure(null, null)).toBe(true);
    expect(isAmbiguousSendFailure(409, "INVOICE_EMAIL_IN_PROGRESS")).toBe(true);
    expect(isAmbiguousSendFailure(502, "INVOICE_EMAIL_FAILED")).toBe(false);
    expect(isAmbiguousSendFailure(403, "INVOICE_EMAIL_MAILBOX_UNAVAILABLE")).toBe(false);
  });
  it("runs at most N at a time and keeps going after a failure", async () => {
    let inflight = 0; let max = 0; const seen: number[] = [];
    await runPool([1, 2, 3, 4, 5, 6, 7, 8, 9], 4, async (n) => {
      inflight++; max = Math.max(max, inflight);
      await new Promise((r) => setTimeout(r, 2));
      inflight--; seen.push(n);
      if (n === 3) throw new Error("x");
    });
    expect(max).toBe(4);
    expect(seen.sort()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });
  it("validates test recipients 1 to 5", () => {
    expect(parseTestRecipients("a@b.co, c@d.co")).toEqual(["a@b.co", "c@d.co"]);
    expect(parseTestRecipients("nope")).toBeNull();
    expect(parseTestRecipients("a@b.co,b@b.co,c@b.co,d@b.co,e@b.co,f@b.co")).toBeNull();
  });
  it("send is step 4 once everything is issued", () => {
    expect(currentStep(run([inv()]) as never)).toBe(4);
    expect(currentStep(run([inv({ status: "draft" })]) as never)).toBe(3);
  });
});

for (const lang of ["en", "es"] as const) {
  const L = lang === "en"
    ? { ready: "Ready", held: "Held", statement: "Goes on the monthly statement", send2: "Send 2 selected", sendTest: "Send me a test", sent: "Sent", noEmail: "No email", uncertain: "Delivery uncertain", saveTo: "Save to Aspen Ridge HOA's billing emails" }
    : { ready: "Lista", held: "Retenida", statement: "Va en el estado de cuenta mensual", send2: "Enviar 2 seleccionadas", sendTest: "Enviarme una prueba", sent: "Enviada", noEmail: "Sin correo", uncertain: "Entrega incierta", saveTo: "Guardar en los correos de facturación de Aspen Ridge HOA" };

  describe(`IC17 review & send (${lang})`, () => {
    beforeEach(async () => { await i18n.changeLanguage(lang); });

    it("renders rows, defaults, blocked, filters and search with independent counts", async () => {
      map = { ...base,
        "GET /api/invoices/runs/monthly": run([inv(), inv({ id: "i2" }), inv({ id: "i3" }), inv({ id: "i4" }), inv({ id: "i5" })]),
        "GET /api/invoices/runs/monthly/send-list": [
          srow(),
          srow({ id: "i2", number: "MA-1002", customerName: "1st Bank", billingCustomerName: "1st Bank", sendMonthlyStatement: true, defaultTo: ["ap@bank.test"] }),
          srow({ id: "i3", number: "MA-1003", customerName: "Elm Court", blocked: "INVOICE_EMAIL_DELIVERY_UNCERTAIN" }),
          srow({ id: "i4", number: "MA-1004", customerName: "Oak Way", deliveryState: "sent", lastSentAt: T }),
          srow({ id: "i5", number: "MA-1005", customerName: "Pine Lot", billingCustomerName: "Pine Lot", defaultTo: ["x@pine.test"] }),
        ] };
      mount();
      expect((await screen.findByTestId("step-4")).dataset.state).toBe("current");
      expect(await screen.findByTestId("section-review-send")).toBeTruthy();
      expect(screen.queryByTestId("dialog-confirm-send")).toBeNull();
      expect(screen.getByTestId("status-send-i1").textContent).toBe(L.ready);
      expect(screen.getByTestId("row-send-i1").textContent).toContain("2026–28 contract");
      expect(screen.getByTestId("row-send-i1").textContent).not.toMatch(/contract contract|Contrato 2026/);
      expect(screen.getByTestId("status-send-i2").textContent).toBe(L.held);
      expect(screen.getByTestId("text-statement-i2").textContent).toContain(L.statement);
      expect(screen.getByTestId("status-send-i3").textContent).toBe(L.uncertain);
      expect((screen.getByTestId("checkbox-send-i3") as HTMLButtonElement).disabled).toBe(true);
      expect((screen.getByTestId("checkbox-send-i4") as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByTestId("status-send-i4").textContent).toContain(L.sent);
      expect(screen.getByTestId("button-send-selected").textContent).toContain(L.send2);
      expect(screen.getByTestId("text-tile-send-ready").textContent).toBe("2");
      expect(screen.getByTestId("text-tile-send-held").textContent).toBe("1");
      expect(screen.getByTestId("button-send-test").textContent).toContain(L.sendTest);

      fireEvent.change(screen.getByTestId("input-send-search"), { target: { value: "pine" } });
      expect(screen.queryByTestId("row-send-i1")).toBeNull();
      expect(screen.getByTestId("row-send-i5")).toBeTruthy();
      expect(screen.getByTestId("filter-send-ready").textContent).toContain("2");
      fireEvent.change(screen.getByTestId("input-send-search"), { target: { value: "" } });
      fireEvent.click(screen.getByTestId("filter-send-held"));
      expect(screen.getByTestId("row-send-i2")).toBeTruthy();
      expect(screen.queryByTestId("row-send-i1")).toBeNull();
      fireEvent.click(screen.getByTestId("filter-send-all"));
      fireEvent.click(screen.getByTestId("checkbox-send-i1"));
      expect(screen.getByTestId("status-send-i1").textContent).toBe(L.held);
      expect(screen.getByTestId("text-tile-send-ready").textContent).toBe("1");
      fireEvent.click(screen.getByTestId("button-remove-i5-x@pine.test"));
      expect(screen.getByTestId("status-send-i5").textContent).toBe(L.noEmail);
      expect(screen.getByTestId("save-i5").textContent).toContain(lang === "en" ? "Save to Pine Lot" : "Pine Lot");
    });

    it("edits recipients, saves through customer setup, and never sends after a failed save", async () => {
      let saveFails = true;
      map = { ...base,
        "GET /api/invoices/runs/monthly": run([inv()]),
        "GET /api/invoices/runs/monthly/send-list": [srow({ billingCustomerId: "parent1" })],
        "GET /api/customers/parent1/setup": { customer: { id: "parent1", name: "Aspen Ridge HOA", updatedAt: T }, contacts: [], missingFields: [] },
        "PATCH /api/customers/parent1/setup": () => { if (saveFails) throw new Error('400: {"code":"BILLING_EMAILS_TOO_LONG"}'); return { ok: true }; },
        "POST /api/invoices/i1/send": { ok: true },
      };
      mount();
      fireEvent.click(await screen.findByTestId("button-add-i1"));
      const input = screen.getByTestId("input-add-i1");
      fireEvent.change(input, { target: { value: "bad" } });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(screen.getByTestId("error-add-i1")).toBeTruthy();
      fireEvent.change(input, { target: { value: "ops@aspen.test" } });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(screen.getByTestId("chip-i1-ops@aspen.test")).toBeTruthy();
      expect(screen.getByTestId("save-i1").textContent).toContain(L.saveTo);
      expect(screen.getByTestId("checkbox-save-i1").getAttribute("data-state")).toBe("checked");
      fireEvent.click(screen.getByTestId("button-send-selected"));
      expect(await screen.findByTestId("error-save-i1")).toBeTruthy();
      expect(calls("PATCH", "/api/customers/parent1/setup")[0][2]).toEqual({ customer: { billingEmails: ["ap@aspen.test", "ops@aspen.test"] }, expectedUpdatedAt: T });
      expect(calls("POST", "/api/invoices/i1/send")).toHaveLength(0);
      expect(screen.getByTestId("chip-i1-ops@aspen.test")).toBeTruthy();
      saveFails = false;
      fireEvent.click(screen.getByTestId("button-retry-send-i1"));
      await waitFor(() => expect(calls("POST", "/api/invoices/i1/send")).toHaveLength(1));
      expect(calls("POST", "/api/invoices/i1/send")[0][2]).toEqual({ to: ["ap@aspen.test", "ops@aspen.test"] });
    });

    it("unticked save sends the edit for this invoice only", async () => {
      map = { ...base, "GET /api/invoices/runs/monthly": run([inv()]), "GET /api/invoices/runs/monthly/send-list": [srow()], "POST /api/invoices/i1/send": { ok: true } };
      mount();
      fireEvent.click(await screen.findByTestId("button-add-i1"));
      fireEvent.change(screen.getByTestId("input-add-i1"), { target: { value: "one@aspen.test" } });
      fireEvent.keyDown(screen.getByTestId("input-add-i1"), { key: "Enter" });
      fireEvent.click(screen.getByTestId("button-remove-i1-ap@aspen.test"));
      fireEvent.click(screen.getByTestId("checkbox-save-i1"));
      fireEvent.click(screen.getByTestId("button-send-selected"));
      await waitFor(() => expect(calls("POST", "/api/invoices/i1/send")).toHaveLength(1));
      expect(calls("POST", "/api/invoices/i1/send")[0][2]).toEqual({ to: ["one@aspen.test"] });
      expect(fx.request.mock.calls.some((c) => String(c[1]).includes("/api/customers/"))).toBe(false);
    });

    it("previews in a sandboxed drawer and sends a test to the signed-in user", async () => {
      map = { ...base, "GET /api/invoices/runs/monthly": run([inv()]), "GET /api/invoices/runs/monthly/send-list": [srow({ deliveryState: "sent", lastSentAt: T }), srow({ id: "i2", number: "MA-1002" })],
        "GET /api/invoices/i1/send-preview": { subject: "Invoice MA-1001", preview: "$1,250.00 due", html: "<p>Hello</p>", text: "", defaultTo: ["ap@aspen.test"],
          sender: "High Plains <info@hp.test>", attachment: { filename: "MA-1001.pdf", size: 10 }, history: [], blocked: null },
        "POST /api/invoices/i1/send-test": (b: unknown) => ({ ok: true, number: "MA-1001", to: (b as { to: string[] }).to }),
        "POST /api/invoices/i2/send-test": (b: unknown) => ({ ok: true, number: "MA-1002", to: (b as { to: string[] }).to }) };
      mount();
      fireEvent.click(await screen.findByTestId("button-send-test"));
      const pop = await screen.findByTestId("popover-send-test");
      expect((within(pop).getByTestId("input-test-to") as HTMLInputElement).value).toBe("randy@highplains.test");
      fireEvent.click(within(pop).getByTestId("button-send-test-go"));
      await waitFor(() => expect(calls("POST", "/api/invoices/i2/send-test")).toHaveLength(1));
      fireEvent.click(await screen.findByTestId("button-preview-i1"));
      const drawer = await screen.findByTestId("drawer-send-preview");
      const frame = await within(drawer).findByTestId("frame-preview");
      expect(frame.getAttribute("sandbox")).toBe("");
      expect(frame.getAttribute("srcdoc")).toBe("<p>Hello</p>");
      expect(within(drawer).getByTestId("text-preview-preheader").textContent).toBe("$1,250.00 due");
      expect(within(drawer).getByTestId("text-preview-from").textContent).toContain("info@hp.test");
      expect((within(drawer).getByTestId("button-drawer-send") as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(within(drawer).getByTestId("button-drawer-test"));
      await waitFor(() => expect(calls("POST", "/api/invoices/i1/send-test")[0][2]).toEqual({ to: ["randy@highplains.test"] }));
      expect(calls("POST", "/api/invoices/i1/send")).toHaveLength(0);
    });
  });
}

describe("IC17 batches", () => {
  it("sends 16 with four in flight, one failure leaves 15 sent, refreshes once, warns on leave", async () => {
    const ids = Array.from({ length: 16 }, (_, i) => `s${i + 1}`);
    let inflight = 0; let max = 0;
    const gates: (() => void)[] = [];
    const sendMap: Record<string, unknown> = {};
    for (const id of ids) sendMap[`POST /api/invoices/${id}/send`] = () => new Promise((res, rej) => {
      inflight++; max = Math.max(max, inflight);
      gates.push(() => { inflight--; if (id === "s7") rej(new Error('502: {"error":"INVOICE_EMAIL_FAILED"}')); else res({ ok: true }); });
    });
    map = { ...base, ...sendMap,
      "GET /api/invoices/runs/monthly": run(ids.map((id) => inv({ id }))),
      "GET /api/invoices/runs/monthly/send-list": ids.map((id, i) => srow({ id, number: `MA-${1100 + i}`, defaultTo: [`${id}@x.test`] })) };
    mount();
    await screen.findByTestId("row-send-s16");
    const runBefore = runGets(); const listBefore = listGets();
    fireEvent.click(screen.getByTestId("button-send-selected"));
    await waitFor(() => expect(gates.length).toBe(4));
    expect(unsavedGuard.isDirty()).toBe(true);
    const ev = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    let released = 0;
    while (released < 16) {
      await waitFor(() => expect(gates.length).toBeGreaterThan(released));
      await act(async () => { gates[released++](); await Promise.resolve(); });
    }
    await waitFor(() => expect(screen.getByTestId("text-send-progress").textContent).toContain("15 sent, 1 failed"));
    expect(max).toBe(4);
    expect(screen.getByTestId("error-send-s7")).toBeTruthy();
    expect(screen.getByTestId("button-retry-send-s7")).toBeTruthy();
    expect(ids.filter((id) => calls("POST", `/api/invoices/${id}/send`).length === 1)).toHaveLength(16);
    await waitFor(() => expect(runGets()).toBe(runBefore + 1));
    expect(listGets()).toBe(listBefore + 1);
    expect(unsavedGuard.isDirty()).toBe(false);
  });

  it("pushes four at a time and refreshes once", async () => {
    const ids = Array.from({ length: 9 }, (_, i) => `d${i + 1}`);
    let inflight = 0; let max = 0;
    const m: Record<string, unknown> = {};
    for (const id of ids) m[`POST /api/invoices/${id}/push`] = async () => {
      inflight++; max = Math.max(max, inflight);
      await new Promise((r) => setTimeout(r, 5));
      inflight--;
      if (id === "d2") throw new Error('502: {"error":"QBO_UNAVAILABLE"}');
      return inv({ id, status: "issued" });
    };
    map = { ...base, ...m, "GET /api/invoices/runs/monthly": run(ids.map((id) => inv({ id, status: "draft" }))) };
    mount();
    expect((await screen.findByTestId("step-3")).dataset.state).toBe("current");
    const before = runGets();
    fireEvent.click(screen.getByTestId("button-push-all"));
    await waitFor(() => expect(screen.getByTestId("button-push-all").textContent).not.toContain("Pushing"));
    await waitFor(() => expect(runGets()).toBe(before + 1));
    expect(max).toBe(4);
    expect(ids.every((id) => calls("POST", `/api/invoices/${id}/push`).length === 1)).toBe(true);
    expect(await screen.findByTestId("error-run-i:d2")).toBeTruthy();
  });

  it("marks step 4 done once every ticked row is sent", async () => {
    map = { ...base, "GET /api/invoices/runs/monthly": run([inv()]),
      "GET /api/invoices/runs/monthly/send-list": [srow({ deliveryState: "sent", lastSentAt: T }), srow({ id: "i2", sendMonthlyStatement: true })] };
    mount();
    await waitFor(() => expect(screen.getByTestId("step-4").dataset.state).toBe("done"));
    expect(screen.getByTestId("step-4").getAttribute("aria-current")).toBe("step");
  });

  it("Ready filter, count and Send N agree when a ticked failure is retriable", async () => {
    map = { ...base, "GET /api/invoices/runs/monthly": run([inv()]),
      "GET /api/invoices/runs/monthly/send-list": [srow(), srow({ id: "i2", deliveryState: "failed", lastError: "INVOICE_EMAIL_FAILED" })] };
    mount();
    await screen.findByTestId("row-send-i2");
    expect(screen.getByTestId("filter-send-ready").textContent).toContain("2");
    expect(screen.getByTestId("button-send-selected").textContent).toContain("Send 2 selected");
    fireEvent.click(screen.getByTestId("filter-send-ready"));
    expect(screen.getByTestId("row-send-i1")).toBeTruthy();
    expect(screen.getByTestId("row-send-i2")).toBeTruthy();
  });
});

describe("IC17 integration gaps", () => {
  it.each(["push", "send"] as const)("stops queued %s requests after unmount without cancelling the first four accepted requests", async (operation) => {
    const ids = Array.from({ length: 9 }, (_, i) => `q${i}`);
    const gate = deferred<unknown>();
    const m: Record<string, unknown> = {};
    for (const id of ids) m[`POST /api/invoices/${id}/${operation}`] = () => gate.promise;
    map = { ...base, ...m,
      "GET /api/invoices/runs/monthly": run(ids.map(id => inv({ id, status: operation === "push" ? "draft" : "issued" }))),
      "GET /api/invoices/runs/monthly/send-list": ids.map(id => srow({ id })) };
    const view = mount();
    const button = await screen.findByTestId(operation === "push" ? "button-push-all" : "button-send-selected");
    const before = runGets();
    fireEvent.click(button);
    const requests = () => fx.request.mock.calls.filter(c => c[0] === "POST" && String(c[1]).endsWith(`/${operation}`));
    await waitFor(() => expect(requests()).toHaveLength(4));
    view.unmount();
    await act(async () => { gate.resolve({ ok: true }); await gate.promise; });
    expect(requests()).toHaveLength(4);
    expect(runGets()).toBe(before);
  });

  it("does not PATCH after leaving while the setup GET is pending", async () => {
    const setup = deferred<unknown>();
    map = { ...base, "GET /api/invoices/runs/monthly": run([inv()]),
      "GET /api/invoices/runs/monthly/send-list": [srow()],
      "GET /api/customers/cust1/setup": () => setup.promise,
      "PATCH /api/customers/cust1/setup": { ok: true } };
    const view = mount();
    fireEvent.click(await screen.findByTestId("button-add-i1"));
    fireEvent.change(screen.getByTestId("input-add-i1"), { target: { value: "ops@aspen.test" } });
    fireEvent.keyDown(screen.getByTestId("input-add-i1"), { key: "Enter" });
    fireEvent.click(screen.getByTestId("button-save-now-i1"));
    await waitFor(() => expect(calls("GET", "/api/customers/cust1/setup")).toHaveLength(1));
    view.unmount();
    await act(async () => { setup.resolve({ customer: { updatedAt: T } }); await setup.promise; });
    expect(calls("PATCH", "/api/customers/cust1/setup")).toHaveLength(0);
    expect(calls("POST", "/api/invoices/i1/send")).toHaveLength(0);
  });

  it("stops serialized recipient saves on unmount while preserving the already accepted PATCH", async () => {
    const patch = deferred<unknown>();
    map = { ...base, "GET /api/invoices/runs/monthly": run([inv()]),
      "GET /api/invoices/runs/monthly/send-list": [srow(), srow({ id: "i2" }), srow({ id: "i3" })],
      "GET /api/customers/cust1/setup": { customer: { updatedAt: T } },
      "PATCH /api/customers/cust1/setup": () => patch.promise };
    const view = mount();
    for (const id of ["i1", "i2", "i3"]) {
      fireEvent.click(await screen.findByTestId(`button-add-${id}`));
      fireEvent.change(screen.getByTestId(`input-add-${id}`), { target: { value: `${id}@aspen.test` } });
      fireEvent.keyDown(screen.getByTestId(`input-add-${id}`), { key: "Enter" });
      fireEvent.click(screen.getByTestId(`button-save-now-${id}`));
    }
    await waitFor(() => expect(calls("PATCH", "/api/customers/cust1/setup")).toHaveLength(1));
    view.unmount();
    await act(async () => { patch.resolve({ ok: true }); await patch.promise; });
    expect(calls("GET", "/api/customers/cust1/setup")).toHaveLength(1);
    expect(calls("PATCH", "/api/customers/cust1/setup")).toHaveLength(1);
    expect(fx.request.mock.calls.filter(c => c[0] === "POST" && String(c[1]).endsWith("/send"))).toHaveLength(0);
  });

  it("locks INTERNAL_ERROR after successful delivery until the final authoritative list proves Sent", async () => {
    const refreshed = deferred<unknown>();
    let reads = 0;
    map = { ...base, "GET /api/invoices/runs/monthly": run([inv()]),
      "GET /api/invoices/runs/monthly/send-list": () => ++reads === 1 ? [srow()] : refreshed.promise,
      "POST /api/invoices/i1/send": () => { throw new Error('500: {"error":"INTERNAL_ERROR"}'); } };
    mount();
    fireEvent.click(await screen.findByTestId("button-send-selected"));
    await screen.findByTestId("text-send-locked-i1");
    expect(screen.queryByTestId("button-retry-send-i1")).toBeNull();
    expect((screen.getByTestId("checkbox-send-i1") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("button-send-selected") as HTMLButtonElement).disabled).toBe(true);
    expect(calls("POST", "/api/invoices/i1/send")).toHaveLength(1);
    await act(async () => { refreshed.resolve([srow({ deliveryState: "sent", lastSentAt: T, blocked: "INVOICE_ALREADY_SENT" })]); await refreshed.promise; });
    await waitFor(() => expect(screen.getByTestId("status-send-i1").textContent).toContain("Sent"));
    expect(screen.queryByTestId("button-retry-send-i1")).toBeNull();
    expect(calls("POST", "/api/invoices/i1/send")).toHaveLength(1);
  });

  it("dismisses an irrelevant save error for a successful send-only override without claiming a customer save", async () => {
    map = { ...base, "GET /api/invoices/runs/monthly": run([inv()]),
      "GET /api/invoices/runs/monthly/send-list": [srow()],
      "GET /api/customers/cust1/setup": { customer: { id: "cust1", updatedAt: T }, contacts: [], missingFields: [] },
      "PATCH /api/customers/cust1/setup": () => { throw new Error('500: {"code":"SAVE_FAILED"}'); },
      "POST /api/invoices/i1/send": { ok: true } };
    mount();
    fireEvent.click(await screen.findByTestId("button-add-i1"));
    fireEvent.change(screen.getByTestId("input-add-i1"), { target: { value: "ops@aspen.test" } });
    fireEvent.keyDown(screen.getByTestId("input-add-i1"), { key: "Enter" });
    fireEvent.click(screen.getByTestId("button-send-selected"));
    expect(await screen.findByTestId("error-save-i1")).toBeTruthy();
    expect(calls("POST", "/api/invoices/i1/send")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("checkbox-save-i1"));
    expect(screen.queryByTestId("error-save-i1")).toBeNull();
    fireEvent.click(screen.getByTestId("button-send-selected"));
    await waitFor(() => expect(screen.getByTestId("status-send-i1").textContent).toContain("Sent"));
    expect(calls("PATCH", "/api/customers/cust1/setup")).toHaveLength(1);
    expect(calls("POST", "/api/invoices/i1/send")).toHaveLength(1);
    expect(screen.queryByTestId("error-save-i1")).toBeNull();
    expect(screen.queryByTestId("text-saved-i1")).toBeNull();
  });

  it.each(["en", "es"])("H: renders the server's exceptions unchanged with the right count in %s", async (lang) => {
    await i18n.changeLanguage(lang);
    const ex = (id: string, over: Record<string, unknown>) => ({ paymentId: id, termId: "t1", agreementId: "a1", customerId: "c", customerName: "Oak Way", seasonLabel: "2026",
      form: "ours", billingType: "equal_monthly", component: "Contract", isFee: false, amountCents: 100, po: null, reviewNote: null, ...over });
    map = { ...base, "GET /api/invoices/runs/monthly": run([inv()], { exceptions: [ex("p1", { reasons: ["already_billed"], invoiceNumber: "MA-1001" }), ex("p2", { reasons: ["needs_review"] })] }),
      "GET /api/invoices/runs/monthly/send-list": [srow()] };
    mount();
    expect(await screen.findByTestId("exception-p1")).toBeTruthy();
    expect(screen.getByTestId("exception-p2")).toBeTruthy();
    expect(screen.getByTestId("tile-attention").textContent).toContain(lang === "en" ? "1 more for your information" : "1 más como información");
  });

  it("keeps persisted failures red with translated lastError; retry only when safe", async () => {
    await i18n.changeLanguage("es");
    map = { ...base, "GET /api/invoices/runs/monthly": run([inv()]),
      "GET /api/invoices/runs/monthly/send-list": [srow({ deliveryState: "failed", lastError: "INVOICE_EMAIL_FAILED" }), srow({ id: "i2", deliveryState: "failed", lastError: "INVOICE_EMAIL_FAILED", defaultTo: [] })] };
    mount();
    expect((await screen.findByTestId("status-send-i1")).textContent).toBe("Falló");
    expect(screen.getByTestId("error-send-i1").textContent).toContain("Gmail");
    expect(screen.getByTestId("button-retry-send-i1")).toBeTruthy();
    expect(screen.queryByTestId("button-retry-send-i2")).toBeNull();
    expect((screen.getByTestId("checkbox-send-i1") as HTMLButtonElement).disabled).toBe(false);
  });

  it("locks an uncertain send locally until the list refreshes", async () => {
    let listBlocked: string | null = null;
    map = { ...base, "GET /api/invoices/runs/monthly": run([inv()]),
      "GET /api/invoices/runs/monthly/send-list": () => [srow({ blocked: listBlocked })],
      "POST /api/invoices/i1/send": () => { listBlocked = "INVOICE_EMAIL_DELIVERY_UNCERTAIN"; throw new Error('409: {"error":"INVOICE_EMAIL_DELIVERY_UNCERTAIN"}'); } };
    mount();
    fireEvent.click(await screen.findByTestId("button-send-selected"));
    await waitFor(() => expect(calls("POST", "/api/invoices/i1/send")).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId("status-send-i1").textContent).toBe("Delivery uncertain"));
    expect(screen.queryByTestId("button-retry-send-i1")).toBeNull();
    expect((screen.getByTestId("checkbox-send-i1") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("button-send-selected") as HTMLButtonElement).disabled).toBe(true);
  });

  it("the drawer honours a fresh preview block even if the list said Ready", async () => {
    map = { ...base, "GET /api/invoices/runs/monthly": run([inv()]), "GET /api/invoices/runs/monthly/send-list": [srow()],
      "GET /api/invoices/i1/send-preview": { subject: "s", preview: "p", html: "<p/>", text: "", defaultTo: ["ap@aspen.test"], sender: null,
        attachment: { filename: "a.pdf", size: 1 }, history: [], blocked: "INVOICE_EMAIL_IN_PROGRESS" } };
    mount();
    fireEvent.click(await screen.findByTestId("button-preview-i1"));
    const drawer = await screen.findByTestId("drawer-send-preview");
    await within(drawer).findByTestId("frame-preview");
    expect((within(drawer).getByTestId("button-drawer-send") as HTMLButtonElement).disabled).toBe(true);
    expect(within(drawer).getByTestId("text-preview-state").textContent).toBe("Sending in progress");
  });

  it("shows the review list for issued invoices alongside remaining drafts, and send is blocked while pushing", async () => {
    let release: () => void = () => {};
    map = { ...base, "GET /api/invoices/runs/monthly": run([inv(), inv({ id: "d1", status: "draft" })]), "GET /api/invoices/runs/monthly/send-list": [srow()],
      "POST /api/invoices/d1/push": () => new Promise((r) => { release = () => r(inv({ id: "d1" })); }) };
    mount();
    expect(await screen.findByTestId("row-send-i1")).toBeTruthy();
    expect(screen.getByTestId("step-3").dataset.state).toBe("current");
    fireEvent.click(screen.getByTestId("button-push-all"));
    await waitFor(() => expect((screen.getByTestId("button-send-selected") as HTMLButtonElement).disabled).toBe(true));
    await act(async () => { release(); });
  });

  it("locks a row while Save now is pending and serializes saves per billing customer", async () => {
    const gates: (() => void)[] = [];
    let inflight = 0; let max = 0;
    map = { ...base, "GET /api/invoices/runs/monthly": run([inv()]),
      "GET /api/invoices/runs/monthly/send-list": [srow({ billingCustomerId: "p1" }), srow({ id: "i2", number: "MA-1002", billingCustomerId: "p1" })],
      "GET /api/customers/p1/setup": { customer: { updatedAt: T } },
      "PATCH /api/customers/p1/setup": () => new Promise((r) => { inflight++; max = Math.max(max, inflight); gates.push(() => { inflight--; r({ ok: true }); }); }),
      "POST /api/invoices/i1/send": { ok: true }, "POST /api/invoices/i2/send": { ok: true } };
    mount();
    for (const id of ["i1", "i2"]) {
      fireEvent.click(await screen.findByTestId(`button-add-${id}`));
      fireEvent.change(screen.getByTestId(`input-add-${id}`), { target: { value: `${id}@aspen.test` } });
      fireEvent.keyDown(screen.getByTestId(`input-add-${id}`), { key: "Enter" });
      fireEvent.click(screen.getByTestId(`button-save-now-${id}`));
    }
    await waitFor(() => expect(gates.length).toBe(1));
    expect(screen.queryByTestId("button-add-i1")).toBeNull();
    expect(screen.queryByTestId("button-remove-i1-ap@aspen.test")).toBeNull();
    expect((screen.getByTestId("button-send-selected") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { gates[0](); });
    await waitFor(() => expect(gates.length).toBe(2));
    expect(max).toBe(1);
    await act(async () => { gates[1](); });
    expect(await screen.findByTestId("text-saved-i1")).toBeTruthy();
    expect(await screen.findByTestId("text-saved-i2")).toBeTruthy();
    expect(screen.queryByTestId("save-i1")).toBeNull();
    expect(calls("POST", "/api/invoices/i1/send")).toHaveLength(0);
  });

  it("step 4 stays current while a ticked row is unsent, done ignores unticked rows", async () => {
    map = { ...base, "GET /api/invoices/runs/monthly": run([inv()]),
      "GET /api/invoices/runs/monthly/send-list": [srow({ deliveryState: "sent", lastSentAt: T }), srow({ id: "i2" }), srow({ id: "i3", defaultTo: [], sendMonthlyStatement: true })] };
    mount();
    await screen.findByTestId("row-send-i2");
    expect(screen.getByTestId("step-4").dataset.state).toBe("current");
    fireEvent.click(screen.getByTestId("checkbox-send-i2"));
    await waitFor(() => expect(screen.getByTestId("step-4").dataset.state).toBe("done"));
  });
});
