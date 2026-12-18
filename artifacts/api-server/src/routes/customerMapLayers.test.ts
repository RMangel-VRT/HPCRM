import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { insertCustomerMapLayerSchema, MAP_LAYER_CATALOG } from "@workspace/db";
import { accessRole } from "../../../../lib/db/src/accessRole";
import { ObjectNotFoundError } from "../objectStorage";

vi.mock("../storage", () => ({ storage: {} }));
const { registerCustomerMapLayers } = await import("./customerMapLayers");

let role = "office", company = "company", authenticated = true;
let rows: Map<string, any>;
let nextId = 1;
const present = new Set<string>();
const objects = {
  upload: vi.fn(async (p: string) => ({ uploadURL: "https://example.invalid/put", objectPath: `/objects/${p}` })),
  shareWithCompany: vi.fn(async (path: string) => { if (!present.has(path)) throw new ObjectNotFoundError(); }),
};
const repo = {
  customerExists: vi.fn(async (s: any) => s.companyId === "company" && ["customer", "neighbor"].includes(s.customerId)),
  list: vi.fn(async (s: any) => [...rows.values()].filter(r => r.companyId === s.companyId && r.customerId === s.customerId)),
  get: vi.fn(async (id: string, companyId: string) => { const r = rows.get(id); return r?.companyId === companyId ? r : undefined; }),
  create: vi.fn(async (layer: any) => { const row = { ...layer, id: `layer-${nextId++}` }; rows.set(row.id, row); return row; }),
  updatePath: vi.fn(async (id: string, companyId: string, kmlPath: string) => {
    const r = rows.get(id); if (!r || r.companyId !== companyId) return undefined; r.kmlPath = kmlPath; return r;
  }),
  remove: vi.fn(async (id: string) => { rows.delete(id); }),
};

function app() {
  const a = express(); a.use(express.json());
  a.use((req, _res, next) => { Object.assign(req, { isAuthenticated: () => authenticated,
    user: { id: "editor", name: "Editor", activeRole: role, accessRole: accessRole(role), activeCompanyId: company } }); next(); });
  registerCustomerMapLayers(a, { repository: repo as any, objects: objects as any });
  return request(a);
}
const root = "/api/customers/customer/map-layers";
const path = (name: string, customer = "customer", co = "company") => `/objects/map-layers/${co}/${customer}/${name}`;
const mowing = (kmlPath = path("1_mow.kml")) => ({ name: "Mowing Zones", category: "community", layerType: "mowing", color: "#00FF00", kmlPath });

beforeEach(() => {
  vi.clearAllMocks(); role = "office"; company = "company"; authenticated = true; nextId = 1;
  present.clear(); [path("1_mow.kml"), path("2_new.kml"), path("old.kml"), path("n.kml", "neighbor")].forEach(p => present.add(p));
  rows = new Map([
    ["outline", { id: "outline", companyId: "company", customerId: "customer", category: "base", layerType: "community_outline",
      name: "Community Outline", color: "#00FFFF", kmlPath: path("old.kml") }],
    ["foreign", { id: "foreign", companyId: "company", customerId: "neighbor", category: "base", layerType: "community_outline",
      name: "Community Outline", color: "#00FFFF", kmlPath: path("n.kml", "neighbor") }],
  ]);
});

describe("ML1 upload URL", () => {
  it("signs through the scoped uploader under this company and customer", async () => {
    const res = await app().post(`${root}/upload-url`).send({ fileName: "Mow Plan..KMZ", contentType: "application/vnd.google-earth.kmz" }).expect(200);
    expect(objects.upload).toHaveBeenCalledTimes(1);
    expect(objects.upload.mock.calls[0][0]).toMatch(/^map-layers\/company\/customer\/\d+_Mow_Plan\.KMZ$/);
    expect(res.body).toEqual({ uploadURL: "https://example.invalid/put", objectPath: expect.stringMatching(/^\/objects\/map-layers\/company\/customer\//) });
  });
  it("rejects files that are not .kml or .kmz", async () => {
    for (const body of [{ fileName: "plan.pdf" }, { fileName: "" }, {}]) {
      const res = await app().post(`${root}/upload-url`).send(body).expect(400);
      expect(res.body).toEqual({ code: "MAP_LAYER_FILE_TYPE", message: "Choose a .kml or .kmz file." });
    }
    expect(objects.upload).not.toHaveBeenCalled();
  });
});

describe("ML1 create", () => {
  it("creates the layer and grants company read on the uploaded file", async () => {
    const res = await app().post(root).send(mowing()).expect(200);
    expect(res.body).toMatchObject({ ...mowing(), customerId: "customer", companyId: "company" });
    expect(objects.shareWithCompany).toHaveBeenCalledWith(path("1_mow.kml"), "editor", "company");
    expect(repo.create).toHaveBeenCalledTimes(1);
  });
  it("ignores a client-sent company or customer and rejects paths for another customer or company", async () => {
    for (const kmlPath of [path("x.kml", "neighbor"), path("x.kml", "customer", "other"), `${path("")}../neighbor/x.kml`,
      path(""), "/objects/uploads/x", "/objects/map-documents/company/customer/x"]) {
      const res = await app().post(root).send({ ...mowing(kmlPath), customerId: "neighbor", companyId: "other" }).expect(400);
      expect(res.body.code).toBe("MAP_LAYER_PATH_INVALID");
    }
    expect(objects.shareWithCompany).not.toHaveBeenCalled(); expect(repo.create).not.toHaveBeenCalled();
  });
  it("rejects a duplicate catalog type and a duplicate custom name with 409", async () => {
    let res = await app().post(root).send({ ...mowing(), category: "base", layerType: "community_outline", color: "#FF0000" }).expect(409);
    expect(res.body).toEqual({ code: "MAP_LAYER_EXISTS", message: "This property already has a Community Outline layer. Upload to replace it." });
    rows.set("c", { id: "c", companyId: "company", customerId: "customer", category: "custom", layerType: "custom", name: "Dog Park", color: "#FFFFFF", kmlPath: path("c.kml") });
    res = await app().post(root).send({ ...mowing(), category: "custom", layerType: "custom", name: " dog park ", color: "#FF0000" }).expect(409);
    expect(res.body.code).toBe("MAP_LAYER_EXISTS");
    expect(repo.create).not.toHaveBeenCalled();
  });
  it("rejects a colour already used on this property with 409", async () => {
    const res = await app().post(root).send({ ...mowing(), color: "#00ffff" }).expect(409);
    expect(res.body).toEqual({ code: "MAP_LAYER_COLOR_IN_USE", message: "Cyan is already used by Community Outline. Pick another color." });
  });
  it("returns 409 MAP_LAYER_FILE_MISSING when the upload never landed", async () => {
    const res = await app().post(root).send(mowing(path("never.kml"))).expect(409);
    expect(res.body).toEqual({ code: "MAP_LAYER_FILE_MISSING", message: "The file didn't finish uploading. Try again." });
    expect(repo.create).not.toHaveBeenCalled();
  });
  it("returns coded 400 for invalid layer details", async () => {
    const res = await app().post(root).send({ ...mowing(), category: "snow" }).expect(400);
    expect(res.body.code).toBe("MAP_LAYER_INVALID"); expect(typeof res.body.message).toBe("string");
  });
});

describe("ML1 replace and delete", () => {
  it("replace sets the ACL on the new file and updates only the path", async () => {
    const res = await app().patch(`${root}/outline`).send({ kmlPath: path("2_new.kml") }).expect(200);
    expect(objects.shareWithCompany).toHaveBeenCalledWith(path("2_new.kml"), "editor", "company");
    expect(repo.updatePath).toHaveBeenCalledWith("outline", "company", path("2_new.kml"));
    expect(res.body).toMatchObject({ id: "outline", kmlPath: path("2_new.kml"), name: "Community Outline", color: "#00FFFF" });
  });
  it("replace rejects extra keys, foreign paths and missing files", async () => {
    for (const body of [{ kmlPath: path("2_new.kml"), color: "#FF0000" }, { name: "x" }, {}])
      expect((await app().patch(`${root}/outline`).send(body).expect(400)).body.code).toBe("MAP_LAYER_INVALID");
    expect((await app().patch(`${root}/outline`).send({ kmlPath: path("n.kml", "neighbor") }).expect(400)).body.code).toBe("MAP_LAYER_PATH_INVALID");
    expect((await app().patch(`${root}/outline`).send({ kmlPath: path("never.kml") }).expect(409)).body.code).toBe("MAP_LAYER_FILE_MISSING");
    expect(repo.updatePath).not.toHaveBeenCalled();
  });
  it("replace and delete return 404 for another customer's layer", async () => {
    expect((await app().patch(`${root}/foreign`).send({ kmlPath: path("2_new.kml") }).expect(404)).body.code).toBe("MAP_LAYER_NOT_FOUND");
    expect((await app().delete(`${root}/foreign`).expect(404)).body.code).toBe("MAP_LAYER_NOT_FOUND");
    expect(rows.has("foreign")).toBe(true); expect(repo.remove).not.toHaveBeenCalled();
  });
  it("delete removes this customer's layer", async () => {
    await app().delete(`${root}/outline`).expect(200);
    expect(rows.has("outline")).toBe(false);
  });
});

describe("ML1 shared guard", () => {
  it.each(["crew_supervisor", "field", "shop_manager", "field_manager", "landscape_supervisor"])("%s can read but not write", async r => {
    role = r; const client = app();
    expect((await client.get(root).expect(200)).body).toHaveLength(1);
    for (const res of [
      await client.post(`${root}/upload-url`).send({ fileName: "a.kml" }),
      await client.post(root).send(mowing()),
      await client.patch(`${root}/outline`).send({ kmlPath: path("2_new.kml") }),
      await client.delete(`${root}/outline`),
    ]) { expect(res.status).toBe(403); expect(res.body.code).toBe("MAP_LAYER_FORBIDDEN"); }
    expect(rows.has("outline")).toBe(true);
  });
  it.each(["mapping", "office", "admin", "account_manager"])("%s can write", async r => {
    role = r; const client = app();
    await client.post(`${root}/upload-url`).send({ fileName: "a.kml" }).expect(200);
    await client.post(root).send(mowing()).expect(200);
    await client.patch(`${root}/outline`).send({ kmlPath: path("2_new.kml") }).expect(200);
  });
  it("401 signed out, 409 company changed, 404 customer outside the active company", async () => {
    const client = app();
    authenticated = false; expect((await client.get(root).expect(401)).body.code).toBe("MAP_LAYER_SIGN_IN");
    authenticated = true;
    expect((await client.get(root).set("X-Company-Id", "other").expect(409)).body.code).toBe("MAP_LAYER_COMPANY_CHANGED");
    await client.get(root).set("X-Company-Id", "company").expect(200);
    expect((await client.get("/api/customers/stranger/map-layers").expect(404)).body.code).toBe("MAP_LAYER_CUSTOMER_NOT_FOUND");
    company = "other"; await client.get(root).expect(404);
  });
  it("unexpected failures return a coded 500", async () => {
    repo.create.mockRejectedValueOnce(new Error("db down"));
    expect((await app().post(root).send(mowing()).expect(500)).body).toEqual({
      code: "MAP_LAYER_FAILED", message: "The map layer couldn't be saved. Reload and try again." });
  });
});

describe("ML1 layer catalog", () => {
  const base = { customerId: "c", companyId: "co", name: "n", kmlPath: "/objects/x", color: "#123456" };
  it("enforces category/type consistency and accepts ice_melt_buckets", () => {
    expect(insertCustomerMapLayerSchema.safeParse({ ...base, category: "snow", layerType: "mowing" }).success).toBe(false);
    expect(insertCustomerMapLayerSchema.safeParse({ ...base, category: "snow", layerType: "custom" }).success).toBe(false);
    expect(insertCustomerMapLayerSchema.safeParse({ ...base, category: "custom", layerType: "mowing" }).success).toBe(false);
    expect(insertCustomerMapLayerSchema.safeParse({ ...base, category: "snow", layerType: "ice_melt_buckets" }).success).toBe(true);
    expect(insertCustomerMapLayerSchema.safeParse({ ...base, category: "custom", layerType: "custom" }).success).toBe(true);
    for (const l of MAP_LAYER_CATALOG)
      expect(insertCustomerMapLayerSchema.safeParse({ ...base, category: l.category, layerType: l.type }).success).toBe(true);
  });
});
