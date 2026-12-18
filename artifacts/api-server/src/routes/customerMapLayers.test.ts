import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { insertCustomerMapLayerSchema, MAP_LAYER_CATALOG } from "@workspace/db";
import { accessRole } from "../../../../lib/db/src/accessRole";
import { ObjectNotFoundError } from "../objectStorage";

const storageMock = vi.hoisted(() => ({ updateCustomerMapLayer: vi.fn() }));
vi.mock("../storage", () => ({ storage: storageMock }));
const { registerCustomerMapLayers, customerMapLayerRepository } = await import("./customerMapLayers");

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
  // Mirrors storage.updateCustomerMapLayer: one write of exactly the given keys, plus updated_at.
  update: vi.fn(async (id: string, companyId: string, changes: Record<string, unknown>) => {
    const r = rows.get(id); if (!r || r.companyId !== companyId) return undefined;
    Object.assign(r, changes, { updatedAt: new Date() }); return { ...r };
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
    let res = await app().post(root).send({ ...mowing(), category: "base", layerType: "community_outline", name: "Community Outline", color: "#FF0000" }).expect(409);
    expect(res.body).toEqual({ code: "MAP_LAYER_EXISTS", message: "This property already has a Community Outline layer. Upload to replace it." });
    rows.set("c", { id: "c", companyId: "company", customerId: "customer", category: "custom", layerType: "custom", name: "Dog Park", color: "#FFFFFF", kmlPath: path("c.kml") });
    res = await app().post(root).send({ ...mowing(), category: "custom", layerType: "custom", name: " dog park ", color: "#1E90FF" }).expect(409);
    expect(res.body.code).toBe("MAP_LAYER_EXISTS");
    expect(repo.create).not.toHaveBeenCalled();
  });
  it("ML4: a standard create always saves the catalog color, even when a custom layer already uses that color", async () => {
    rows.set("c", { id: "c", companyId: "company", customerId: "customer", category: "custom", layerType: "custom", name: "Old", color: "#00FF00", kmlPath: path("c.kml") });
    let res = await app().post(root).send({ ...mowing(), color: "#00ffff" }).expect(200);
    expect(res.body.color).toBe("#00FF00");
    rows.delete(res.body.id);
    res = await app().post(root).send({ ...mowing(), color: "not a color" }).expect(200);
    expect(res.body.color).toBe("#00FF00");
  });
  it("ML4: a standard create accepts a name and defaults to the catalog label", async () => {
    let res = await app().post(root).send({ ...mowing(), name: "  Front lawn  " }).expect(200);
    expect(res.body.name).toBe("Front lawn");
    rows.delete(res.body.id);
    const { name: _omit, ...noName } = mowing();
    res = await app().post(root).send(noName).expect(200);
    expect(res.body.name).toBe("Mowing Zones");
    rows.delete(res.body.id);
    res = await app().post(root).send({ ...mowing(), name: "x".repeat(81) }).expect(400);
    expect(res.body).toEqual({ code: "MAP_LAYER_INVALID", message: "Enter a layer name up to 80 characters." });
  });
  it("ML4: a custom create with a catalog color is a 400; with another custom layer's color a 409", async () => {
    const custom = (color: string, name = "Dog Park") => ({ ...mowing(), category: "custom", layerType: "custom", name, color });
    let res = await app().post(root).send(custom("#00FF00")).expect(400);
    expect(res.body).toEqual({ code: "MAP_LAYER_INVALID", message: "Pick one of the custom layer colors." });
    rows.set("c", { id: "c", companyId: "company", customerId: "customer", category: "custom", layerType: "custom", name: "Pond", color: "#1E90FF", kmlPath: path("c.kml") });
    res = await app().post(root).send(custom("#1e90ff")).expect(409);
    expect(res.body).toEqual({ code: "MAP_LAYER_COLOR_IN_USE", message: "Dodger Blue is already used by Pond. Pick another color." });
    expect(repo.create).not.toHaveBeenCalled();
    res = await app().post(root).send(custom("#ffffff")).expect(200);
    expect(res.body).toMatchObject({ category: "custom", name: "Dog Park", color: "#FFFFFF" });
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
    expect(repo.update).toHaveBeenCalledTimes(1);
    expect(repo.update).toHaveBeenCalledWith("outline", "company", { kmlPath: path("2_new.kml") });
    expect(res.body).toMatchObject({ id: "outline", kmlPath: path("2_new.kml"), name: "Community Outline", color: "#00FFFF" });
  });
  it("replace rejects foreign paths and missing files", async () => {
    expect((await app().patch(`${root}/outline`).send({ kmlPath: path("n.kml", "neighbor") }).expect(400)).body.code).toBe("MAP_LAYER_PATH_INVALID");
    expect((await app().patch(`${root}/outline`).send({ kmlPath: path("never.kml") }).expect(409)).body.code).toBe("MAP_LAYER_FILE_MISSING");
    expect(repo.update).not.toHaveBeenCalled();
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

describe("ML4 save changes (PATCH)", () => {
  const custom = (id: string, name: string, color: string) =>
    rows.set(id, { id, companyId: "company", customerId: "customer", category: "custom", layerType: "custom", name, color, kmlPath: path(`${id}.kml`) });
  const snapshot = () => JSON.stringify([...rows.values()]);

  it("{ name } renames a standard layer (type unchanged) and a custom layer", async () => {
    let res = await app().patch(`${root}/outline`).send({ name: "  Site boundary " }).expect(200);
    expect(res.body).toMatchObject({ name: "Site boundary", layerType: "community_outline", color: "#00FFFF", kmlPath: path("old.kml") });
    expect(repo.update).toHaveBeenLastCalledWith("outline", "company", { name: "Site boundary" });
    custom("c1", "Dog Park", "#1E90FF");
    res = await app().patch(`${root}/c1`).send({ name: "Dog Run" }).expect(200);
    expect(res.body.name).toBe("Dog Run");
    // Its own name (case change) is not a duplicate.
    await app().patch(`${root}/c1`).send({ name: "DOG RUN" }).expect(200);
  });
  it("a duplicate custom name is a 409; a bad length is a 400", async () => {
    custom("c1", "Dog Park", "#1E90FF"); custom("c2", "Pond", "#FFFFFF");
    let res = await app().patch(`${root}/c2`).send({ name: " dog park " }).expect(409);
    expect(res.body).toEqual({ code: "MAP_LAYER_EXISTS", message: "Another custom layer is already named dog park." });
    for (const name of ["   ", "x".repeat(81)]) {
      res = await app().patch(`${root}/c2`).send({ name }).expect(400);
      expect(res.body).toEqual({ code: "MAP_LAYER_INVALID", message: "Enter a layer name up to 80 characters." });
    }
    expect(repo.update).not.toHaveBeenCalled();
  });
  it("{ color } works on a custom layer and is a 400 on a standard one", async () => {
    custom("c1", "Dog Park", "#1E90FF"); custom("c2", "Pond", "#FFFFFF");
    let res = await app().patch(`${root}/c1`).send({ color: "#7fff00" }).expect(200);
    expect(res.body.color).toBe("#7FFF00");
    res = await app().patch(`${root}/c1`).send({ color: "#ffffff" }).expect(409);
    expect(res.body.code).toBe("MAP_LAYER_COLOR_IN_USE");
    res = await app().patch(`${root}/c1`).send({ color: "#FF0000" }).expect(400);
    expect(res.body.message).toBe("Pick one of the custom layer colors.");
    res = await app().patch(`${root}/outline`).send({ color: "#7FFF00" }).expect(400);
    expect(res.body).toEqual({ code: "MAP_LAYER_INVALID", message: "Standard layers keep their own color." });
    expect(repo.update).toHaveBeenCalledTimes(1);
  });
  it("{ kmlPath, name, color } applies all three in one update", async () => {
    custom("c1", "Dog Park", "#1E90FF");
    const res = await app().patch(`${root}/c1`).send({ kmlPath: path("2_new.kml"), name: "Dog Run", color: "#FF1493" }).expect(200);
    expect(repo.update).toHaveBeenCalledTimes(1);
    expect(repo.update).toHaveBeenCalledWith("c1", "company", { kmlPath: path("2_new.kml"), name: "Dog Run", color: "#FF1493" });
    expect(res.body).toMatchObject({ kmlPath: path("2_new.kml"), name: "Dog Run", color: "#FF1493" });
  });
  it("if any one key is invalid, nothing changes", async () => {
    custom("c1", "Dog Park", "#1E90FF"); custom("c2", "Pond", "#FFFFFF");
    const before = snapshot();
    const cases: [Record<string, string>, number][] = [
      [{ kmlPath: path("2_new.kml"), name: "Dog Run", color: "#FF0000" }, 400],        // catalog color
      [{ kmlPath: path("2_new.kml"), name: "Pond", color: "#FF1493" }, 409],           // duplicate name
      [{ kmlPath: path("2_new.kml"), name: "", color: "#FF1493" }, 400],               // empty name
      [{ kmlPath: path("never.kml"), name: "Dog Run", color: "#FF1493" }, 409],        // file missing
      [{ kmlPath: path("x.kml", "neighbor"), name: "Dog Run", color: "#FF1493" }, 400], // foreign path
      [{ kmlPath: path("2_new.kml"), name: "Dog Run", color: "#FFFFFF" }, 409],        // color in use
    ];
    for (const [body, status] of cases) await app().patch(`${root}/c1`).send(body).expect(status);
    expect(repo.update).not.toHaveBeenCalled();
    expect(snapshot()).toBe(before);
  });
  it("an empty body or an unknown key is a 400", async () => {
    for (const body of [{}, { isActive: "false" }, { name: "x", category: "snow" }, { kmlPath: path("2_new.kml"), companyId: "other" }]) {
      const res = await app().patch(`${root}/outline`).send(body).expect(400);
      expect(res.body.code).toBe("MAP_LAYER_INVALID");
    }
    expect(repo.update).not.toHaveBeenCalled();
  });
  it("every PATCH moves updated_at", async () => {
    const old = new Date("2020-01-01T00:00:00Z");
    custom("c1", "Dog Park", "#1E90FF");
    for (const body of [{ name: "Dog Run" }, { color: "#FF1493" }, { kmlPath: path("2_new.kml") }]) {
      rows.get("c1").updatedAt = old;
      const res = await app().patch(`${root}/c1`).send(body).expect(200);
      expect(new Date(res.body.updatedAt).getTime()).toBeGreaterThan(old.getTime());
    }
  });
  it("the default repository writes only the given keys through storage, which sets updated_at", async () => {
    storageMock.updateCustomerMapLayer.mockResolvedValueOnce({ id: "x" });
    await customerMapLayerRepository.update("x", "company", { name: "N" });
    expect(storageMock.updateCustomerMapLayer).toHaveBeenCalledWith("x", "company", { name: "N" });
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
