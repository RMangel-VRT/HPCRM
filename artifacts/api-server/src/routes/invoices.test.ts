import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  createDraftInvoice: vi.fn(), patchDraftInvoice: vi.fn(), createInvoiceLine: vi.fn(), patchInvoiceLine: vi.fn(),
  deleteInvoiceLine: vi.fn(), reorderInvoiceLines: vi.fn(), cancelDraftInvoice: vi.fn(),
  listInvoices: vi.fn(), readInvoice: vi.fn(), readInvoiceEvents: vi.fn(), isInvoiceCenterEnabled: vi.fn(), log: vi.fn(),
  renderInvoicePdf: vi.fn(),
  previewEstimateRates: vi.fn(),
  pushInvoice: vi.fn(), voidInvoice: vi.fn(), ensureIssuedInvoicePdf: vi.fn(), readIssuedInvoicePdf: vi.fn(),
  emailInvoice: vi.fn(), previewInvoiceEmail: vi.fn(),
  updateQboInvoice: vi.fn(), acknowledgeInvoiceDrift: vi.fn(),
  paymentPullStatus: vi.fn(), pullPayments: vi.fn(), requestPaymentRefresh: vi.fn(),
  previewMonthlyRun: vi.fn(), createMonthlyRun: vi.fn(), saveComponentCategories: vi.fn(), monthlyRunReminder: vi.fn(),
  listInvoicePickerPlants: vi.fn(), quickList: vi.fn(), categoryList: vi.fn(), irrigationList: vi.fn(), getHardscapeCatalog: vi.fn(),
}));
vi.mock("../services/invoices", () => mocks);
vi.mock("../services/invoiceReads", () => mocks);
vi.mock("../services/invoiceFeature", () => mocks);
vi.mock("../services/invoicePdf", () => mocks);
vi.mock("../services/estimateRates", () => mocks);
vi.mock("../services/invoiceQbo", () => mocks);
vi.mock("../services/invoiceIssuedPdf", () => mocks);
vi.mock("../services/invoiceEmail", () => mocks);
vi.mock("../services/invoicePayments", () => mocks);
vi.mock("../services/invoiceMonthly", () => mocks);
vi.mock("../services/invoicePicker", () => mocks);
vi.mock("../services/estimateQuickItems", () => ({ estimateQuickCatalog: { list: mocks.quickList } }));
vi.mock("../services/estimateServiceCategories", () => ({ estimateCategoryCatalog: { list: mocks.categoryList } }));
vi.mock("../lib/irrigationCatalog", () => ({ irrigationCatalog: { list: mocks.irrigationList } }));
vi.mock("../storage", () => ({ storage: { getHardscapeCatalog: mocks.getHardscapeCatalog } }));
vi.mock("../lib/logger", () => ({ logger: { error: mocks.log } }));
import { registerInvoiceRoutes } from "./invoices";
import { InvoiceError } from "../services/invoiceErrors";
import { DocumentRendererUnavailable } from "../services/documents/browser";

const endpoints = [
  ["get", "/api/invoices/runs/monthly?month=2032-12-01", {}, "previewMonthlyRun", 200],
  ["post", "/api/invoices/runs/monthly", { month: "2032-12-01" }, "createMonthlyRun", 200],
  ["put", "/api/invoices/runs/monthly/categories", { components: ["Branch"], category: "grounds_contract" }, "saveComponentCategories", 200],
  ["get", "/api/invoices/runs/monthly/reminder", {}, "monthlyRunReminder", 200],
  ["post", "/api/invoices/payments/refresh", { force: true }, "pullPayments", 200],
  ["get", "/api/invoices/payments/status", {}, "paymentPullStatus", 200],
  ["post", "/api/invoices/i/repush", {}, "updateQboInvoice", 200],
  ["post", "/api/invoices/i/acknowledge-drift", { note: "Reviewed" }, "acknowledgeInvoiceDrift", 200],
  ["post", "/api/invoices/i/send", { to: ["owner@example.test"] }, "emailInvoice", 200],
  ["get", "/api/invoices/i/send-preview", {}, "previewInvoiceEmail", 200],
  ["post", "/api/invoices/i/push", { acknowledgeWarnings: true }, "pushInvoice", 200],
  ["post", "/api/invoices/i/pdf/issued", {}, "ensureIssuedInvoicePdf", 200],
  ["get", "/api/invoices/i/pdf/issued", {}, "readIssuedInvoicePdf", 200],
  ["get", "/api/invoices/i/labor-rates", {}, "previewEstimateRates", 200],
  ["get", "/api/invoices/i/pdf", {}, "renderInvoicePdf", 200],
  ["get", "/api/invoices", {}, "listInvoices", 200],
  ["post", "/api/invoices", { customerId: "c", kind: "standalone", title: "T" }, "createDraftInvoice", 201],
  ["get", "/api/invoices/i", {}, "readInvoice", 200],
  ["patch", "/api/invoices/i", { title: "T" }, "patchDraftInvoice", 200],
  ["post", "/api/invoices/i/lines", { category: "plants", description: "P", unit: "ea" }, "createInvoiceLine", 201],
  ["patch", "/api/invoices/i/lines/l", { quantity: null }, "patchInvoiceLine", 200],
  ["delete", "/api/invoices/i/lines/l", {}, "deleteInvoiceLine", 200],
  ["post", "/api/invoices/i/lines/reorder", { lineIds: ["l"] }, "reorderInvoiceLines", 200],
  ["post", "/api/invoices/i/cancel", { reason: "Mistake" }, "cancelDraftInvoice", 200],
  ["get", "/api/invoices/i/events", {}, "readInvoiceEvents", 200],
] as const;
function appFor(role: string | null = "admin", company: string | null = "a", activeTags: string[] = []) {
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => {
    req.isAuthenticated = (() => role !== null) as typeof req.isAuthenticated;
    req.user = { id: "actor", activeRole: role, activeCompanyId: company, activeTags } as Express.User;
    next();
  });
  registerInvoiceRoutes(app); return app;
}
beforeEach(() => {
  vi.resetAllMocks();
  for (const [key, fn] of Object.entries(mocks)) if (key !== "log") fn.mockResolvedValue({ id: "i" });
  mocks.isInvoiceCenterEnabled.mockResolvedValue(true);
  mocks.renderInvoicePdf.mockResolvedValue({ buffer: Buffer.from("%PDF fixture"), filename: "MA-1001.pdf" });
  mocks.readIssuedInvoicePdf.mockResolvedValue({ buffer: Buffer.from("%PDF issued"), filename: "PR-1001.pdf" });
});
describe("invoice push, void and issued PDF boundaries", () => {
  it("restricts drift actions, requires notes and refresh payloads, never permits manual Paid", async () => {
    expect((await request(appFor("field", "a", ["billing"])).post("/api/invoices/i/repush").send({})).status).toBe(403);
    expect((await request(appFor("office")).post("/api/invoices/i/repush").send({})).status).toBe(200);
    expect((await request(appFor("office")).post("/api/invoices/i/acknowledge-drift").send({ note: "Reviewed" })).status).toBe(403);
    expect((await request(appFor()).post("/api/invoices/i/acknowledge-drift").send({ note: " " })).status).toBe(400);
    expect((await request(appFor()).post("/api/invoices/i/acknowledge-drift").send({ note: " Reviewed " })).status).toBe(200);
    expect(mocks.acknowledgeInvoiceDrift).toHaveBeenCalledWith("a", "actor", "i", { note: "Reviewed" });
    expect((await request(appFor()).post("/api/invoices/payments/refresh").send({ force: "yes" })).status).toBe(400);
    expect((await request(appFor()).patch("/api/invoices/i").send({ paymentState: "paid" })).status).toBe(400);
    expect((await request(appFor("field", "a", ["billing"])).post("/api/invoices/payments/refresh").send({ force: true })).status).toBe(200);
  });
  it("only allows active admins to void and validates a required reason", async () => {
    for (const role of ["office", "field"]) expect((await request(appFor(role, "a", ["billing"]))
      .post("/api/invoices/i/void").send({ reason: "Correction" })).status).toBe(403);
    expect(mocks.voidInvoice).not.toHaveBeenCalled();
    expect((await request(appFor()).post("/api/invoices/i/void").send({ reason: " " })).status).toBe(400);
    expect((await request(appFor()).post("/api/invoices/i/void").send({ reason: "Correction" })).status).toBe(200);
    expect(mocks.voidInvoice).toHaveBeenCalledWith("a", "actor", "i", { reason: "Correction" });
  });
  it("passes explicit warning acknowledgement, scopes stored PDF access, and exposes safe failures only", async () => {
    expect((await request(appFor()).post("/api/invoices/i/push").send({ acknowledgeWarnings: true })).status).toBe(200);
    expect(mocks.pushInvoice).toHaveBeenCalledWith("a", "actor", "i", { acknowledgeWarnings: true });
    expect((await request(appFor()).post("/api/invoices/i/push").send({ acknowledgeWarnings: "yes" })).status).toBe(400);
    mocks.pushInvoice.mockRejectedValueOnce(new InvoiceError(409, "DOC_NUMBER_IN_USE"));
    expect((await request(appFor()).post("/api/invoices/i/push").send({})).body).toEqual({ error: "DOC_NUMBER_IN_USE" });
    const pdf = await request(appFor()).get("/api/invoices/i/pdf/issued");
    expect(pdf.headers["cache-control"]).toBe("no-store");
    expect(pdf.headers["content-type"]).toContain("application/pdf");
    expect(mocks.readIssuedInvoicePdf).toHaveBeenCalledWith("a", "i");
  });
});
describe("invoice PDF disposition", () => {
  it("preserves unavailable-renderer handling without exposing internal details", async () => {
    mocks.renderInvoicePdf.mockRejectedValue(new DocumentRendererUnavailable("EXECUTABLE_NOT_FOUND"));
    const response = await request(appFor()).get("/api/invoices/i/pdf");
    expect(response.status).toBe(503); expect(response.body).toEqual({ error: "DOCUMENT_RENDERER_UNAVAILABLE" });
    expect(response.headers["cache-control"]).toBe("no-store");
  });
  it.each([["", "inline", "MA-1001.pdf"], ["?download=1", "attachment", "MA-1001-rev1.pdf"]])("serves %s with correct no-store PDF filename", async (query, disposition, filename) => {
    mocks.renderInvoicePdf.mockResolvedValue({ buffer: Buffer.from("%PDF fixture"), filename });
    const res = await request(appFor()).get(`/api/invoices/i/pdf${query}`);
    expect(res.status).toBe(200); expect(res.headers["content-type"]).toContain("application/pdf");
    expect(res.headers["content-disposition"]).toBe(`${disposition}; filename="${filename}"`);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(mocks.renderInvoicePdf).toHaveBeenCalledWith("a", "i");
  });
});
describe("all ten invoice route boundaries", () => {
  it("allows active billing tags but preserves 403 for untagged staff", async () => {
    expect((await request(appFor("field", "a", ["billing"])).get("/api/invoices")).status).toBe(200);
    expect((await request(appFor("field")).get("/api/invoices")).status).toBe(403);
    expect((await request(appFor("field", "a", ["billing"])).get("/api/invoices").set("X-Company-Id", "b")).status).toBe(409);
  });
  it("feature GET is protected but works with flag off and does not expose inaccessible company settings", async () => {
    for (const enabled of [false, true]) {
      mocks.isInvoiceCenterEnabled.mockResolvedValue(enabled);
      const response = await request(appFor()).get("/api/invoices/feature");
      expect(response.status).toBe(200); expect(response.body).toEqual({ enabled });
      expect(response.headers["cache-control"]).toBe("no-store");
    }
    expect((await request(appFor(null)).get("/api/invoices/feature")).status).toBe(401);
    expect((await request(appFor("field")).get("/api/invoices/feature")).status).toBe(403);
    mocks.isInvoiceCenterEnabled.mockRejectedValue(new Error("unreadable"));
    expect((await request(appFor()).get("/api/invoices/feature")).status).toBe(500);
  });
  it("previews only the scoped invoice customer's rates", async () => {
    mocks.readInvoice.mockResolvedValue({ customerId: "customer-a" });
    mocks.previewEstimateRates.mockResolvedValue({ items: [], governingContexts: [] });
    expect((await request(appFor()).get("/api/invoices/i/labor-rates")).body).toEqual({ items: [], governingContexts: [] });
    expect(mocks.readInvoice).toHaveBeenCalledWith("a", "i");
    expect(mocks.previewEstimateRates).toHaveBeenCalledWith("a", "customer-a");
  });
  it.each(endpoints)("guards auth/company/roles before flag on %s %s", async (method, url, body, service, success) => {
    for (const role of [null, "field", "field_manager", "landscape_supervisor", "crew_supervisor", "chemical_manager", "irrigation_manager", "shop_manager", "mapping"]) {
      const response = await request(appFor(role))[method](url).send(body);
      expect(response.status).toBe(role === null ? 401 : 403);
      expect(response.headers["cache-control"]).toBe("no-store");
    }
    expect((await request(appFor("admin", null))[method](url).send(body)).status).toBe(403);
    expect((await request(appFor())[method](url).set("X-Company-Id", "b").send(body)).status).toBe(409);
    expect(mocks.isInvoiceCenterEnabled).not.toHaveBeenCalled();
    expect(mocks[service]).not.toHaveBeenCalled();
    for (const role of ["admin", "office"]) {
      const response = await request(appFor(role))[method](url).set("X-Company-Id", "a").send(body);
      if (service === "acknowledgeInvoiceDrift" && role === "office") { expect(response.status).toBe(403); continue; }
      expect(response.status).toBe(success);
      if (service === "renderInvoicePdf" || service === "readIssuedInvoicePdf") expect(response.headers["content-type"]).toContain("application/pdf");
      else expect(response.body).toEqual({ id: "i" });
      expect(response.headers["cache-control"]).toBe("no-store");
      const firstArg = mocks[service].mock.calls.at(-1)?.[0];
      if (service === "emailInvoice" || service === "previewInvoiceEmail") expect(firstArg.activeCompanyId).toBe("a");
      else expect(firstArg).toBe("a");
    }
  });
  it.each(endpoints)("returns disabled 404 before parsing input on %s %s", async (method, url, _body, service) => {
    mocks.isInvoiceCenterEnabled.mockResolvedValue(false);
    const response = await request(appFor())[method](url).send({ invalid: true });
    expect(response.status).toBe(404); expect(response.body).toEqual({ error: "INVOICE_CENTER_DISABLED" });
    expect(response.headers["cache-control"]).toBe("no-store"); expect(mocks[service]).not.toHaveBeenCalled();
  });
  it.each(endpoints)("maps domain, overflow and unique conflicts on %s %s", async (method, url, body, service) => {
    for (const [error, status, code] of [
      [new InvoiceError(409, "INVOICE_NOT_DRAFT"), 409, "INVOICE_NOT_DRAFT"],
      [new InvoiceError(404, "NOT_FOUND"), 404, "NOT_FOUND"],
      [new RangeError("PRIVATE"), 422, "AMOUNT_OUT_OF_RANGE"],
      [{ cause: { code: "23505", detail: "PRIVATE" } }, 409, "CONFLICT"],
      [{ code: "22003", detail: "PRIVATE" }, 422, "AMOUNT_OUT_OF_RANGE"],
    ] as const) {
      mocks[service].mockRejectedValue(error);
      const response = await request(appFor())[method](url).send(body);
      expect(response.status).toBe(status); expect(response.body).toEqual({ error: code });
    }
    expect(mocks.log).not.toHaveBeenCalled();
  });
  it.each(endpoints)("logs no PostgreSQL detail on %s %s", async (method, url, body, service) => {
    mocks[service].mockRejectedValue({ code: "XX000", detail: "PRIVATE", message: "PRIVATE" });
    const response = await request(appFor())[method](url).send(body);
    expect(response.status).toBe(500); expect(response.body).toEqual({ error: "INTERNAL_ERROR" });
    expect(mocks.log).toHaveBeenCalledWith({ code: "XX000" }, "Invoice request failed");
    expect(JSON.stringify(mocks.log.mock.calls)).not.toContain("PRIVATE");
  });
  it("rejects strict PATCHes, client state/source/amounts and unsupported creation", async () => {
    for (const url of ["/api/invoices/i", "/api/invoices/i/lines/l"])
      for (const body of [{}, { status: "issued" }, { amountCents: 1 }, { live: false }, { sourceId: "x" }])
        expect((await request(appFor()).patch(url).send(body)).status).toBe(400);
    expect((await request(appFor()).post("/api/invoices").send({ customerId: "c", title: "T", kind: "monthly" })).status).toBe(400);
    expect((await request(appFor()).get("/api/invoices?status=garbage")).status).toBe(400);
    expect((await request(appFor()).get("/api/invoices?unknown=true")).status).toBe(400);
    expect((await request(appFor()).post("/api/invoices/i/lines").send({ rateKey: "labor", rateCents: 100 })).status).toBe(400);
    expect(mocks.patchDraftInvoice).not.toHaveBeenCalled(); expect(mocks.patchInvoiceLine).not.toHaveBeenCalled();
  });
  it("preserves explicit null and safe fallback logging", async () => {
    await request(appFor()).patch("/api/invoices/i/lines/l").send({ quantity: null, rateCents: null });
    expect(mocks.patchInvoiceLine).toHaveBeenCalledWith("a", "actor", "i", "l", { quantity: null, rateCents: null });
    mocks.listInvoices.mockRejectedValue({ code: "PRIVATE_DATA" });
    await request(appFor()).get("/api/invoices");
    expect(mocks.log).toHaveBeenCalledWith({ code: "INVOICE_ERROR" }, "Invoice request failed");
  });
});

describe("IC12 invoice picker reads and catalog saves", () => {
  it("lets a billing-tagged field user search every picker source through invoice auth, active rows only", async () => {
    const billing = appFor("crew_supervisor", "a", ["billing"]);
    mocks.quickList.mockResolvedValue([{ id: "f1", isActive: true }, { id: "f2", isActive: false }]);
    mocks.categoryList.mockResolvedValue([{ id: "s1", isActive: false }, { id: "s2", isActive: true }]);
    const fees = await request(billing).get("/api/invoices/picker/quick-items?kind=fee");
    expect(fees.status).toBe(200);
    expect(fees.body).toEqual([{ id: "f1", isActive: true }]);
    expect(mocks.quickList).toHaveBeenCalledWith("a", "fee");
    expect((await request(billing).get("/api/invoices/picker/service-categories")).body).toEqual([{ id: "s2", isActive: true }]);
    expect((await request(billing).get("/api/invoices/i/labor-rates")).status).toBe(200);
    expect((await request(billing).get("/api/invoices/picker/plants?search=pa")).status).toBe(200);
    expect(mocks.listInvoicePickerPlants).toHaveBeenCalledWith("a", "pa");
    expect((await request(billing).get("/api/invoices/picker/hardscape?search=pav")).status).toBe(200);
    expect(mocks.getHardscapeCatalog).toHaveBeenCalledWith("a", { search: "pav", category: undefined, includeInactive: false });
    expect((await request(billing).get("/api/invoices/picker/irrigation?brand=Rain")).status).toBe(200);
    expect(mocks.irrigationList).toHaveBeenCalledWith("a", { search: undefined, category: undefined, brand: "Rain", includeInactive: false });
    // Unknown filters and kinds are refused; non-billing field users stay out.
    expect((await request(billing).get("/api/invoices/picker/quick-items?kind=bogus")).status).toBe(400);
    expect((await request(billing).get("/api/invoices/picker/hardscape?includeInactive=true")).status).toBe(400);
    expect((await request(appFor("crew_supervisor")).get("/api/invoices/picker/quick-items?kind=fee")).status).toBe(403);
  });
  it("only admin and office may save a Custom line to a catalog; billing users can still add catalog lines", async () => {
    const custom = { lineType: "custom", quantity: "1", name: "Rip rap", unit: "EA", unitPriceCents: 100, umbrellaKey: "landscape_materials" };
    const billing = appFor("crew_supervisor", "a", ["billing"]);
    const denied = await request(billing).post("/api/invoices/i/lines").send({ ...custom, saveToCatalog: { catalog: "hardscape" } });
    expect(denied.status).toBe(403);
    expect(denied.body).toEqual({ error: "CATALOG_SAVE_FORBIDDEN" });
    expect(mocks.createInvoiceLine).not.toHaveBeenCalled();
    expect((await request(billing).post("/api/invoices/i/lines").send({ lineType: "fee", quickItemId: "f1", quantity: "1" })).status).toBe(201);
    expect((await request(billing).post("/api/invoices/i/lines").send(custom)).status).toBe(201);
    expect((await request(appFor("office")).post("/api/invoices/i/lines").send({ ...custom, saveToCatalog: { catalog: "hardscape" } })).status).toBe(201);
  });
});
