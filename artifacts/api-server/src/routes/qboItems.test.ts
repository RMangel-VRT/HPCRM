import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  cachedItems: vi.fn(), createItem: vi.fn(), incomeAccounts: vi.fn(), linkItem: vi.fn(), listUmbrellas: vi.fn(),
  listRevenueGrid: vi.fn(), pullItems: vi.fn(), setUmbrellaActive: vi.fn(), unlinkItem: vi.fn(),
  connection: vi.fn(), writeEnabled: vi.fn(), invoiceEnabled: vi.fn(),
}));
vi.mock("../storage", () => ({ storage: { getQboConnection: mocks.connection } }));
vi.mock("../services/qboClient", () => ({ isQboWriteEnabled: mocks.writeEnabled }));
vi.mock("../services/invoiceFeature", () => ({ isInvoiceCenterEnabled: mocks.invoiceEnabled }));
vi.mock("../services/qboItems", async original => {
  const actual = await original<typeof import("../services/qboItems")>();
  return { ...actual, ...mocks };
});
import router from "./qboItems";
import revenueGridRouter from "./revenueGrid";
import { QboItemError } from "../services/qboItems";
function appFor(role: string | null = "admin", company: string | null = "a") {
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => {
    req.isAuthenticated = (() => role !== null) as typeof req.isAuthenticated;
    req.user = { activeRole: role, activeCompanyId: company } as Express.User; next();
  });
  app.use("/api/qbo", router);
  app.use("/api/revenue-grid", revenueGridRouter);
  return app;
}
const paths = [["get", "/umbrellas"], ["post", "/items/pull"], ["get", "/items/cache"], ["get", "/items/income-accounts"],
  ["post", "/umbrellas/link"], ["post", "/umbrellas/unlink"], ["post", "/umbrellas/active"], ["post", "/umbrellas/create-in-qbo"]] as const;
it("hides and rejects contract item setup while Invoice Center is off", async () => {
  mocks.listUmbrellas.mockResolvedValue([{ key: "plants" }, { key: "grounds_contract" }]);
  expect((await request(appFor()).get("/api/qbo/umbrellas")).body.items).toEqual([{ key: "plants" }]);
  expect((await request(appFor()).post("/api/qbo/umbrellas/link").send({ key: "grounds_contract", qboItemId: "id" })).status).toBe(404);
  expect((await request(appFor()).post("/api/qbo/umbrellas/active").send({ key: "grounds_contract", isActive: true })).status).toBe(404);
  mocks.invoiceEnabled.mockResolvedValue(true);
  expect((await request(appFor()).get("/api/qbo/umbrellas")).body.items).toHaveLength(2);
  for (const key of ["grounds_contract", "chemical_contract", "snow_contract", "snow_services"]) {
    expect((await request(appFor()).post("/api/qbo/umbrellas/link").send({ key, qboItemId: "id" })).status).toBe(200);
    expect(mocks.linkItem).toHaveBeenLastCalledWith("a", key, "id");
    expect((await request(appFor()).post("/api/qbo/umbrellas/active").send({ key, isActive: false })).status).toBe(200);
    expect(mocks.setUmbrellaActive).toHaveBeenLastCalledWith("a", key, false);
  }
});
it("exposes GET /api/revenue-grid to any signed-in company user with qboItemName", async () => {
  mocks.listRevenueGrid.mockResolvedValue([{ key: "maintenance_labor", trade: "maintenance", type: "labor", label: "Maintenance Labor", isActive: false, qboItemName: "Maintenance Labor QBO" }]);
  expect((await request(appFor(null)).get("/api/revenue-grid")).status).toBe(401);
  expect((await request(appFor("field", null)).get("/api/revenue-grid")).status).toBe(403);
  expect((await request(appFor("field")).get("/api/revenue-grid").set("X-Company-Id", "b")).status).toBe(409);
  const res = await request(appFor("field")).get("/api/revenue-grid");
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ items: [{ key: "maintenance_labor", trade: "maintenance", type: "labor", label: "Maintenance Labor", isActive: false, qboItemName: "Maintenance Labor QBO" }] });
});
beforeEach(() => {
  vi.resetAllMocks();
  mocks.invoiceEnabled.mockResolvedValue(false);
  mocks.connection.mockResolvedValue({ status: "connected" }); mocks.writeEnabled.mockResolvedValue(false);
  mocks.listUmbrellas.mockResolvedValue([]); mocks.cachedItems.mockResolvedValue({ items: [], lastPulledAt: null });
  mocks.incomeAccounts.mockResolvedValue([]); mocks.pullItems.mockResolvedValue({ pulled: 0 }); mocks.createItem.mockResolvedValue({ qboId: "new" });
});
describe("all seven umbrella/item endpoint boundaries", () => {
  it.each(paths)("authenticates and scopes %s %s before work", async (method, path) => {
    for (const role of [null, "field", "field_manager", "crew_supervisor", "landscape_supervisor", "mapping", "chemical_manager", "shop_manager", "irrigation_manager"]) {
      expect((await request(appFor(role))[method](`/api/qbo${path}`).send({})).status).toBe(role === null ? 401 : 403);
    }
    expect((await request(appFor("office", null))[method](`/api/qbo${path}`)).status).toBe(403);
    expect((await request(appFor())[method](`/api/qbo${path}`).set("X-Company-Id", "b").send({})).status).toBe(409);
    Object.values(mocks).forEach(mock => expect(mock).not.toHaveBeenCalled());
  });
  it.each(["admin", "office"])("allows %s cached reads and CRM-only bindings with writes disabled and disconnected QBO", async role => {
    mocks.connection.mockResolvedValue(null);
    expect((await request(appFor(role)).get("/api/qbo/umbrellas")).body).toEqual({ items: [], qboWriteEnabled: false });
    expect((await request(appFor(role)).get("/api/qbo/items/cache?search=Plant&type=NonInventory")).status).toBe(200);
    expect(mocks.cachedItems).toHaveBeenCalledWith("a", "Plant", "NonInventory");
    expect((await request(appFor(role)).post("/api/qbo/umbrellas/link").send({ key: "plants", qboItemId: "id" })).status).toBe(200);
    expect(mocks.linkItem).toHaveBeenCalledWith("a", "plants", "id");
    expect((await request(appFor(role)).post("/api/qbo/umbrellas/unlink").send({ key: "plants" })).status).toBe(200);
    expect(mocks.unlinkItem).toHaveBeenCalledWith("a", "plants");
  });
  it("permits QBO reads without write access, but server-gates creation with Settings guidance", async () => {
    expect((await request(appFor("office")).post("/api/qbo/items/pull")).status).toBe(200);
    expect(mocks.pullItems).toHaveBeenCalledWith("a");
    expect((await request(appFor("office")).get("/api/qbo/items/income-accounts")).status).toBe(200);
    const result = await request(appFor("office")).post("/api/qbo/umbrellas/create-in-qbo").send({ key: "plants", name: "Plant", incomeAccountId: "inc" });
    expect(result.status).toBe(403); expect(result.body).toMatchObject({ writeDisabled: true });
    expect(result.body.message).toContain("Settings"); expect(mocks.createItem).not.toHaveBeenCalled();
  });
  it("requires a connection for live operations only", async () => {
    mocks.connection.mockResolvedValue(null);
    for (const [method, path] of [["post", "/items/pull"], ["get", "/items/income-accounts"], ["post", "/umbrellas/create-in-qbo"]] as const) {
      expect((await request(appFor())[method](`/api/qbo${path}`)).status).toBe(503);
    }
  });
  it("validates permanent keys, supported types, income account and immutable company fields", async () => {
    mocks.writeEnabled.mockResolvedValue(true);
    for (const body of [{ key: "unknown" }, { key: "plants", name: "Plant" }, { key: "plants", name: "Plant", incomeAccountId: "inc", type: "Inventory" },
      { key: "plants", name: "Plant", incomeAccountId: "inc", companyId: "other" }]) {
      expect((await request(appFor()).post("/api/qbo/umbrellas/create-in-qbo").send(body)).status).toBe(400);
    }
    expect((await request(appFor()).post("/api/qbo/umbrellas/link").send({ key: "unknown", qboItemId: "x" })).status).toBe(400);
    expect((await request(appFor()).post("/api/qbo/umbrellas/unlink").send({ key: "unknown" })).status).toBe(400);
    expect(mocks.createItem).not.toHaveBeenCalled();
  });
  it("passes defaults through to the service and exposes useful duplicate/recovery errors", async () => {
    mocks.writeEnabled.mockResolvedValue(true);
    const body = { key: "plants", name: " Plants ", incomeAccountId: "inc", type: "" };
    expect((await request(appFor("office")).post("/api/qbo/umbrellas/create-in-qbo").send(body)).status).toBe(200);
    expect(mocks.createItem).toHaveBeenCalledWith("a", { key: "plants", name: "Plants", incomeAccountId: "inc", type: undefined });
    mocks.createItem.mockRejectedValue(new QboItemError(409, "Duplicate", { candidate: { qboId: "id", active: true, type: "Service" }, canLink: true }));
    expect((await request(appFor()).post("/api/qbo/umbrellas/create-in-qbo").send(body)).body).toMatchObject({ canLink: true, candidate: { qboId: "id" } });
    mocks.createItem.mockRejectedValue(new QboItemError(502, "Pull and link", { recoveryRequired: true }));
    expect((await request(appFor()).post("/api/qbo/umbrellas/create-in-qbo").send(body)).body).toMatchObject({ recoveryRequired: true });
  });
  it("returns the RC2 rebind guard as 409 FREEZE_REQUIRED pointing at the freeze card", async () => {
    mocks.connection.mockResolvedValue({ status: "connected" });
    const { FREEZE_REQUIRED_MESSAGE } = await import("../services/qboItems");
    const refused = new QboItemError(409, FREEZE_REQUIRED_MESSAGE, { error: "FREEZE_REQUIRED", code: "FREEZE_REQUIRED", unfrozen: 3 });
    mocks.linkItem.mockRejectedValue(refused);
    mocks.unlinkItem.mockRejectedValue(refused);
    for (const [path, body] of [["/umbrellas/link", { key: "landscape_labor", qboItemId: "x" }], ["/umbrellas/unlink", { key: "landscape_labor" }]] as const) {
      const res = await request(appFor()).post(`/api/qbo${path}`).send(body);
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ error: "FREEZE_REQUIRED", code: "FREEZE_REQUIRED", unfrozen: 3 });
      expect(res.body.message).toContain("Freeze issued invoices");
    }
  });
});
