// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { Route, Router, Switch } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const fx = vi.hoisted(() => ({
  user: {} as Record<string, unknown>,
  request: null as unknown as ReturnType<typeof vi.fn>,
}));
vi.mock("@/lib/queryClient", async (orig) => {
  const real = await orig<typeof import("@/lib/queryClient")>();
  fx.request = vi.fn();
  return { ...real, apiRequest: (...a: unknown[]) => (fx.request as unknown as (...x: unknown[]) => unknown)(...a) };
});
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: fx.user }) }));
vi.mock("@/hooks/use-breadcrumbs", () => ({ useSetBreadcrumbs: () => {} }));
vi.mock("@/components/companyDocuments/DocumentPreview", () => ({
  PdfPixelPreview: (p: { url: string; testId?: string }) => <div data-testid={p.testId} data-url={p.url} />,
}));

import i18n from "@/i18n";
import { queryClient } from "@/lib/queryClient";
import { TooltipProvider } from "@/components/ui/tooltip";
import StatementsListPage, { StatementDetailPage } from "./StatementsPage";
import { StatementSettingCard } from "@/components/customer/StatementSettingCard";
import { lastMonthStart, statementState } from "@/lib/statements";
import type { StatementDetail, StatementInvoice } from "@shared/schema";

const item = (id: string, over: Partial<StatementInvoice> = {}): StatementInvoice => ({
  id, invoiceId: `inv-${id}`, qboInvoiceId: null, number: `MA-${id}`, included: true, sortOrder: 0, source: "crm", prefix: "MA",
  date: "2026-04-01", description: `Desc ${id}`, amountCents: 12345, balanceCents: 12345, missing: false, pdfReady: true, ...over,
});
const stmt = (over: Partial<StatementDetail> = {}): StatementDetail => ({
  id: "s1", companyId: "c1", customerId: "cu1", customerName: "Larkspur Commons HOA", customerAddress: "88 Mesa Dr", periodMonth: "2026-04-01",
  number: "ST-2026-04-0007", status: "draft", displayStatus: "ready", sentAt: null, sentById: null, communicationId: null, pdfObjectKey: null,
  poNumber: null, invoices: [item("a"), item("b", { prefix: "PR", included: false, number: "PR-2201", amountCents: 48210, balanceCents: 48210 })],
  branches: [{ code: "N", name: "North", maintenanceCents: 12345, irrigationCents: 0, projectsCents: 0, totalCents: 12345 }],
  unassignedCount: 0, amountDueCents: 12345, crmCount: 2, externalCount: 0, locked: false,
  checks: { contractInvoicesInQuickBooks: true, externalFound: 0, missingCount: 0 }, ...over,
});

type Handler = (method: string, url: string, body: unknown, opts: { headers?: Record<string, string> }) => unknown;
let handler: Handler;
const calls: { method: string; url: string; body: unknown; company?: string }[] = [];
const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { "Content-Type": "application/json" } });
function routes(map: Record<string, unknown>) {
  map = { "GET /api/invoices/feature": { enabled: true }, "GET /api/invoices": [], "GET /api/pending-invoices": [], "GET /api/invoice-sources/waiting-jobs": [], ...map };
  handler = (method, url, body) => {
    const key = `${method} ${url.split("?")[0]}`;
    if (!(key in map)) {
      if (method === "GET") return [];
      throw new Error(`404: {"error":"NOT_MOCKED"}`);
    }
    const v = map[key];
    if (v instanceof Error) throw v;
    return typeof v === "function" ? (v as (b: unknown) => unknown)(body) : v;
  };
}
function mount(path: string) {
  const loc = memoryLocation({ path, record: true });
  render(
    <QueryClientProvider client={queryClient}><TooltipProvider>
      <Router hook={loc.hook}>
        <Switch>
          <Route path="/dashboard/invoicing/runs/statements/:id" component={StatementDetailPage} />
          <Route path="/dashboard/invoicing/runs/statements" component={StatementsListPage} />
          <Route path="/dashboard/invoicing"><div data-testid="hub" /></Route>
        </Switch>
      </Router>
    </TooltipProvider></QueryClientProvider>,
  );
  return loc;
}
beforeEach(async () => {
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  queryClient.clear(); calls.length = 0;
  fx.user = { id: "u1", activeCompanyId: "c1", activeRole: "office", accessRole: "office", activeTags: [], isSuperAdminBool: false };
  fx.request.mockReset();
  fx.request.mockImplementation(async (m: string, u: string, b: unknown, o: { headers?: Record<string, string> } = {}) => {
    calls.push({ method: m, url: u, body: b, company: o?.headers?.["X-Company-Id"] });
    return json(await handler(m, u, b, o));
  });
  await i18n.changeLanguage("en");
});
afterEach(() => cleanup());

describe("IC11 statements", () => {
  it("defaults to last month in Colorado time", () => {
    expect(lastMonthStart(new Date("2026-05-01T05:00:00Z"))).toBe("2026-03-01"); // still Apr 30 in Denver
    expect(lastMonthStart(new Date("2026-01-15T18:00:00Z"))).toBe("2025-12-01");
  });

  it("never treats a missing or unknown balance as Ready or Paid", () => {
    expect(statementState(stmt({ amountDueCents: null }))).toBe("needs_check");
    expect(statementState(stmt({ invoices: [item("a", { balanceCents: null })] }))).toBe("needs_check");
    expect(statementState(stmt({ displayStatus: "paid", invoices: [item("a", { missing: true })] }))).toBe("needs_check");
    expect(statementState(stmt({ invoices: [item("a", { pdfReady: false })] }))).toBe("needs_check");
    expect(statementState(stmt())).toBe("ready");
  });

  it("redirects when Invoice Center is off", async () => {
    routes({ "GET /api/invoices/feature": { enabled: false } });
    mount("/dashboard/invoicing/runs/statements");
    await screen.findByTestId("hub");
  });

  it("lists statements and builds a new one for an opted-in customer with company header", async () => {
    let posted: unknown = null;
    routes({
      "GET /api/statements": [stmt(), stmt({ id: "s2", status: "sent", displayStatus: "sent",
        sentAt: "2026-11-25T18:00:00Z", crmCount: 1, externalCount: 2 })],
      "GET /api/statements/customers": [{ id: "cu2", name: "Pinon Flats Owners" }],
      "POST /api/statements": (b: unknown) => { posted = b; return stmt({ id: "s9", number: "ST-9" }); },
      "GET /api/statements/s9": stmt({ id: "s9", number: "ST-9" }),
    });
    const loc = mount("/dashboard/invoicing/runs/statements");
    await screen.findByTestId("row-statement-s1");
    expect(screen.getByTestId("status-statement-s1").textContent).toBe("Ready to send");
    expect(screen.getByTestId("row-statement-s2").textContent).toContain("1 CRM · 2 IrrigoPro");
    expect(screen.getByTestId("row-statement-s2").textContent).toContain("Sent Nov 25");
    fireEvent.click(screen.getByTestId("button-new-statement"));
    await screen.findByTestId("select-statement-customer");
    fireEvent.click(screen.getByTestId("select-statement-customer"));
    fireEvent.click(await screen.findByTestId("option-customer-cu2"));
    fireEvent.click(screen.getByTestId("button-build-statement"));
    await waitFor(() => expect(posted).toEqual({ customerId: "cu2", month: lastMonthStart().slice(0, 7) }));
    await waitFor(() => expect(loc.history.at(-1)).toBe("/dashboard/invoicing/runs/statements/s9"));
    expect(calls.every((c) => c.company === "c1")).toBe(true);
  });

  it("keeps last-month default but accepts another month without a twelve-month restriction", async () => {
    let posted: unknown;
    routes({ "GET /api/statements": [], "GET /api/statements/customers": [{ id: "cu2", name: "Example Bank" }],
      "POST /api/statements": (body: unknown) => { posted = body; return stmt(); } });
    mount("/dashboard/invoicing/runs/statements");
    await screen.findByTestId("empty-statements");
    fireEvent.click(screen.getByTestId("button-new-statement"));
    const input = await screen.findByTestId("select-statement-month");
    expect(input).toHaveProperty("value", lastMonthStart().slice(0, 7));
    fireEvent.change(input, { target: { value: "2026-11" } });
    fireEvent.click(screen.getByTestId("select-statement-customer"));
    fireEvent.click(await screen.findByTestId("option-customer-cu2"));
    fireEvent.click(screen.getByTestId("button-build-statement"));
    await waitFor(() => expect(posted).toEqual({ customerId: "cu2", month: "2026-11" }));
  });

  it("shows the server's named build failure", async () => {
    routes({
      "GET /api/statements": [],
      "GET /api/statements/customers": [{ id: "cu2", name: "Pinon Flats Owners" }],
      "POST /api/statements": new Error('409: {"error":"STATEMENT_EXISTS","message":"A statement for April 2026 already exists."}'),
    });
    mount("/dashboard/invoicing/runs/statements");
    await screen.findByTestId("empty-statements");
    fireEvent.click(screen.getByTestId("button-new-statement"));
    fireEvent.click(await screen.findByTestId("select-statement-customer"));
    fireEvent.click(await screen.findByTestId("option-customer-cu2"));
    fireEvent.click(screen.getByTestId("button-build-statement"));
    expect((await screen.findByTestId("error-build-statement")).textContent).toBe("A statement for April 2026 already exists.");
  });

  it("renders checks, sources, PR hint, branches without snow, payment and live preview; ticks an item", async () => {
    let patched: unknown = null;
    routes({
      "GET /api/statements/s1": stmt({ poNumber: "PO-42" }),
      "PATCH /api/statements/s1/items/b": (b: unknown) => { patched = b; return stmt({ amountDueCents: 60555, invoices: [item("a"), item("b", { prefix: "PR", number: "PR-2201", included: true, amountCents: 48210, balanceCents: 48210 })] }); },
    });
    mount("/dashboard/invoicing/runs/statements/s1");
    await screen.findByTestId("text-statement-customer");
    expect(screen.getByTestId("text-statement-branches").textContent).toContain("branch");
    expect(screen.getByTestId("text-statement-branches").textContent).toContain("PO-42");
    fireEvent.click(screen.getByTestId("button-preview-statement"));
    expect(document.activeElement?.id).toBe("st-preview-h");
    expect(screen.getByTestId("text-check-unassigned").textContent).toBe("Every line matched a branch");
    expect(screen.getByTestId("text-statement-sources").textContent).toBe("IrrigoPro · read from QuickBooks");
    expect(screen.getByTestId("hint-pr-b").textContent).toBe("project work, not monthly — tick to include");
    expect(screen.getByTestId("table-branches").textContent).not.toMatch(/snow/i);
    expect(screen.getByTestId("text-amount-due").textContent).toBe("$123.45");
    expect(screen.getByTestId("preview-statement-pdf").getAttribute("data-url")).toBe("/api/statements/s1/preview");
    fireEvent.click(screen.getByTestId("checkbox-item-b"));
    await waitFor(() => expect(patched).toEqual({ included: true }));
    await waitFor(() => expect(screen.getByTestId("text-amount-due").textContent).toBe("$605.55"));
    expect(screen.queryByTestId("hint-pr-b")).toBeNull();
  });

  it("names missing invoices and blocks send on unknown balance", async () => {
    routes({ "GET /api/statements/s1": stmt({ amountDueCents: null,
      invoices: [item("a"), item("m", { number: "MA-4410", missing: true, balanceCents: null, amountCents: null, source: "quickbooks" })],
      checks: { contractInvoicesInQuickBooks: false, externalFound: 0, missingCount: 1 } }) });
    mount("/dashboard/invoicing/runs/statements/s1");
    const panel = await screen.findByTestId("panel-missing");
    expect(within(panel).getByTestId("missing-m").textContent).toContain("MA-4410");
    expect(screen.getByTestId("status-statement").textContent).toBe("Needs check");
    expect(screen.getByTestId("button-open-send")).toHaveProperty("disabled", true);
    expect(screen.getByTestId("text-amount-due").textContent).toBe("Balance unknown");
  });

  it("locked disables selections, refresh and send", async () => {
    routes({ "GET /api/statements/s1": stmt({ locked: true }) });
    mount("/dashboard/invoicing/runs/statements/s1");
    await screen.findByTestId("text-locked");
    expect(screen.getByTestId("checkbox-item-a")).toHaveProperty("disabled", true);
    expect(screen.getByTestId("button-refresh-statement")).toHaveProperty("disabled", true);
    expect(screen.getByTestId("button-open-send")).toHaveProperty("disabled", true);
  });

  it("refreshes from QuickBooks and shows named refresh failure", async () => {
    let n = 0;
    routes({ "GET /api/statements/s1": stmt(), "POST /api/statements/s1/refresh": () => {
      n++; if (n === 1) return stmt({ amountDueCents: 999 });
      throw new Error('502: {"error":"QBO_UNAVAILABLE","message":"QuickBooks is down for maintenance."}');
    } });
    mount("/dashboard/invoicing/runs/statements/s1");
    fireEvent.click(await screen.findByTestId("button-refresh-statement"));
    await waitFor(() => expect(screen.getByTestId("text-amount-due").textContent).toBe("$9.99"));
    expect(calls.find((c) => c.url.endsWith("/refresh"))?.body).toEqual({});
    fireEvent.click(screen.getByTestId("button-refresh-statement"));
    await waitFor(() => expect(screen.getByTestId("error-refresh-statement").textContent).toContain("QuickBooks is down for maintenance."));
  });

  it("translates a named invoice PDF failure", async () => {
    routes({ "GET /api/statements/s1": stmt(), "POST /api/statements/s1/refresh": new Error('422: {"error":"PDF_RENDER_FAILED","invoiceNumber":"MA-1188","message":"PDF failed for MA-1188"}') });
    await i18n.changeLanguage("es");
    mount("/dashboard/invoicing/runs/statements/s1");
    fireEvent.click(await screen.findByTestId("button-refresh-statement"));
    await waitFor(() => expect(screen.getByTestId("error-refresh-statement").textContent).toMatch(/MA-1188.*Corríjala/));
  });

  it("previews the email and sends to edited recipients", async () => {
    const previewBodies: unknown[] = []; let sent: unknown = null;
    routes({
      "GET /api/statements/s1": stmt(),
      "POST /api/statements/s1/email-preview": (b: unknown) => { previewBodies.push(b); return {
        subject: "April statement", html: "<p>x</p>", text: "Hello", defaultTo: ["ap@larkspur.org"], sender: "billing@highplains.co",
        attachments: [{ filename: "ST-2026-04-0007.pdf", source: "statement" }, { filename: "MA-a.pdf", source: "crm" }], blocked: null }; },
      "POST /api/statements/s1/send": (b: unknown) => { sent = b; return stmt({ status: "sent", displayStatus: "sent", sentAt: "2026-05-02T16:00:00Z", locked: true }); },
    });
    mount("/dashboard/invoicing/runs/statements/s1");
    fireEvent.click(await screen.findByTestId("button-open-send"));
    const to = await screen.findByTestId("input-send-to");
    expect((to as HTMLInputElement).value).toBe("ap@larkspur.org");
    expect(screen.getByTestId("attachment-MA-a.pdf")).toBeTruthy();
    fireEvent.change(to, { target: { value: "ap@larkspur.org, bad" } });
    expect(screen.getByTestId("error-send-to").textContent).toContain("bad");
    expect(screen.getByTestId("button-confirm-send-statement")).toHaveProperty("disabled", true);
    fireEvent.change(to, { target: { value: "ap@larkspur.org, board@larkspur.org" } });
    fireEvent.change(screen.getByTestId("input-send-note"), { target: { value: "Thanks!" } });
    fireEvent.click(screen.getByTestId("button-update-email-preview"));
    await waitFor(() => expect(previewBodies.at(-1)).toEqual({ subject: "April statement", note: "Thanks!" }));
    expect(previewBodies[0]).toEqual({});
    fireEvent.click(screen.getByTestId("button-confirm-send-statement"));
    await waitFor(() => expect(sent).toEqual({ to: ["ap@larkspur.org", "board@larkspur.org"], subject: "April statement", note: "Thanks!" }));
    await waitFor(() => expect(screen.getByTestId("preview-statement-pdf").getAttribute("data-url")).toBe("/api/statements/s1/pdf"));
    expect(screen.queryByTestId("button-open-send")).toBeNull();
  });

  it("disables send when the email preview is blocked", async () => {
    routes({ "GET /api/statements/s1": stmt(), "POST /api/statements/s1/email-preview": {
      subject: "S", html: "", text: "", defaultTo: ["ap@x.org"], sender: null, attachments: [], blocked: "STATEMENT_MAILBOX_UNAVAILABLE" } });
    mount("/dashboard/invoicing/runs/statements/s1");
    fireEvent.click(await screen.findByTestId("button-open-send"));
    expect((await screen.findByTestId("text-send-preview-blocked")).textContent).toBe("Connect the approved shared info@highplainsprop.com Gmail sender before sending.");
    expect(screen.getByTestId("button-confirm-send-statement")).toHaveProperty("disabled", true);
  });

  it("drops late responses after the company switches (unmount)", async () => {
    let resolve!: (v: unknown) => void;
    routes({ "GET /api/statements/s1": stmt(), "PATCH /api/statements/s1/items/a": () => new Promise((r) => { resolve = r; }) });
    mount("/dashboard/invoicing/runs/statements/s1");
    fireEvent.click(await screen.findByTestId("checkbox-item-a"));
    await waitFor(() => expect(resolve).toBeTypeOf("function"));
    cleanup();
    resolve(stmt({ amountDueCents: 1 }));
    await new Promise((r) => setTimeout(r, 0));
    expect(queryClient.getQueryData(["/api/statements", "c1", "u1", "detail", "s1"])).toMatchObject({ amountDueCents: 12345 });
  });
});

describe("customer statement setting", () => {
  function mountCard() {
    render(<QueryClientProvider client={queryClient}><Router hook={memoryLocation({ path: "/" }).hook}><StatementSettingCard customerId="cu1" /></Router></QueryClientProvider>);
  }
  it("toggles for office users", async () => {
    let saved: unknown = null;
    routes({ "GET /api/statements/customer/cu1/setting": { enabled: false },
      "PATCH /api/statements/customer/cu1/setting": (b: unknown) => { saved = b; return { enabled: true }; } });
    mountCard();
    fireEvent.click(await screen.findByTestId("switch-statement-setting"));
    await waitFor(() => expect(saved).toEqual({ enabled: true }));
    await screen.findByTestId("link-statements");
  });
  it("is hidden for non admin/office and when the feature is off", async () => {
    fx.user = { ...fx.user, activeRole: "field_manager", activeTags: ["billing"] };
    routes({});
    mountCard();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("card-statement-setting")).toBeNull();
    cleanup(); queryClient.clear();
    fx.user = { ...fx.user, activeRole: "office" };
    routes({ "GET /api/invoices/feature": { enabled: false } });
    mountCard();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("card-statement-setting")).toBeNull();
  });
});
