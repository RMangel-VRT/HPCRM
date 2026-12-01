import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { companies, seasons, equipment, snowSeasonEquipment, insertEquipmentSchema, pool as schemaPool } from "@workspace/db";
import { db, pool } from "../db";
import { registerSnowRoutes } from "./snow";
import { validateEquipmentSnowRole } from "../lib/snowEquipmentValidation";
import { accessRole } from "../../../../lib/db/src/accessRole";
import { pickProvided } from "../lib/patchBody";

const a = `sn1-${randomUUID()}`, b = `sn1-${randomUUID()}`;
const early = randomUUID(), latest = randomUUID(), other = randomUUID(), undated = randomUUID();
const asset = randomUUID(), foreignAsset = randomUUID();
function app(role = "admin", companyId: string | null = a, authenticated = true) {
  const instance = express();
  instance.use(express.json());
  instance.use((req, _res, next) => {
    Object.assign(req, { isAuthenticated: () => authenticated,
      user: { id: "synthetic", activeCompanyId: companyId, activeRole: role, accessRole: accessRole(role) } });
    next();
  });
  registerSnowRoutes(instance);
  // Execute the production POST/PATCH equipment route bodies, not copies of
  // their validation logic. Inject only unrelated storage/ACL dependencies.
  const source = readFileSync(new URL("./routes.ts", import.meta.url), "utf8");
  const start = source.indexOf('  app.post("/api/equipment",');
  const end = source.indexOf("  // Delete equipment", start);
  const register = new Function("app", "storage", "validateEquipmentSnowRole", "canEditEquipment",
    "canRetireOrDeleteEquipment", "insertEquipmentSchema", "assertNotParentCustomer", "pickProvided",
    source.slice(start, end).replaceAll(" as UserWithContext", ""));
  const store = {
    createEquipment: async (data: typeof equipment.$inferInsert) => (await db.insert(equipment).values(data).returning())[0],
    getEquipmentById: async (id: string, company: string) =>
      (await db.select().from(equipment).where(and(eq(equipment.id, id), eq(equipment.companyId, company))))[0],
    updateEquipment: async (id: string, company: string, data: Partial<typeof equipment.$inferInsert>) =>
      (await db.update(equipment).set(data).where(and(eq(equipment.id, id), eq(equipment.companyId, company))).returning())[0],
  };
  register(instance, store, validateEquipmentSnowRole,
    (r: string) => ["admin", "office", "shop_manager"].includes(accessRole(r)),
    (r: string) => ["admin", "office", "shop_manager"].includes(accessRole(r)),
    insertEquipmentSchema, async () => false, pickProvided);
  return instance;
}
const body = { name: "Disposable rental", snowRole: "skid_loader", ownership: "rental",
  rentalVendor: "Synthetic vendor", rentalRate: "$100 / month", rentalFrom: "2026-11-01", rentalTo: "2027-02-01" };
const url = (season = latest) => `/api/snow/season-equipment?season=${season}`;
const itemUrl = (id: string, season = latest) => `/api/snow/season-equipment/${id}?season=${season}`;

describe("SN1 real database and production route regression coverage", () => {
  beforeAll(async () => {
    // Replaying the additive migration twice must be harmless.
    for (const filename of ["0103_snow_shell_equipment.sql", "0104_snow_season_unique_constraint.sql"]) {
      const ddl = readFileSync(new URL(`../../../../.migration-backup/migrations/${filename}`, import.meta.url), "utf8");
      await db.execute(sql.raw(ddl)); await db.execute(sql.raw(ddl));
    }
    await db.insert(companies).values([{ id: a, name: "Disposable SN1 A", slug: a }, { id: b, name: "Disposable SN1 B", slug: b }]);
    await db.insert(seasons).values([
      { id: early, companyId: a, name: "Earlier", startDate: "2026-01-01", endDate: "2027-12-31" },
      { id: latest, companyId: a, name: "Latest", startDate: "2026-11-01", endDate: "2027-03-31" },
      { id: undated, companyId: a, name: "Undated" },
      { id: other, companyId: b, name: "Other company", startDate: "2026-11-25", endDate: "2027-04-01" },
    ]);
    await db.insert(equipment).values([
      { id: asset, companyId: a, name: "Owned fixture", equipmentType: "truck", snowRole: "plow_truck", notes: "Private" },
      { id: foreignAsset, companyId: b, name: "Foreign fixture", equipmentType: "truck" },
    ]);
  });
  afterAll(async () => {
    vi.useRealTimers();
    await db.delete(companies).where(inArray(companies.id, [a, b]));
    await Promise.all([pool.end(), schemaPool.end()]);
  });
  it("defaults to the latest-start overlapping dated season using Colorado today", async () => {
    // UTC November 1, but October 31 in Colorado: the November season must not win.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-01T02:00:00Z"));
    expect((await request(app()).get("/api/snow/season")).body.season.id).toBe(early);
    vi.setSystemTime(new Date("2026-11-29T20:00:00Z"));
    const result = await request(app()).get("/api/snow/season");
    expect(result.status).toBe(200); expect(result.body.season.id).toBe(latest);
    expect(result.body.seasons.map((row: { id: string }) => row.id)).toEqual([latest, early]);
    expect((await request(app()).get(`/api/snow/season?season=${early}`)).body.season.id).toBe(early);
    for (const id of [other, undated, "missing"]) expect((await request(app()).get(`/api/snow/season?season=${id}`)).status).toBe(404);
    expect((await request(app()).get("/api/snow/season?season=a&season=b")).status).toBe(400);
    vi.setSystemTime(new Date("2030-01-01T20:00:00Z"));
    expect((await request(app()).get("/api/snow/season")).body.season).toBeNull();
    vi.useRealTimers();
  });
  it("validates and clears the snow role on the existing POST and PATCH equipment routes", async () => {
    const instance = app();
    expect((await request(instance).post("/api/equipment").send({ name: "Bad", equipmentType: "truck", snowRole: "tractor" })).status).toBe(400);
    expect((await request(instance).patch(`/api/equipment/${asset}`).send({ snowRole: "tractor" })).status).toBe(400);
    for (const role of ["", null, "atv", "spreader", "snowblower", "shovel_truck", "skid_loader", "plow_truck"]) {
      const response = await request(instance).patch(`/api/equipment/${asset}`).send({ snowRole: role });
      expect(response.status).toBe(200); expect(response.body.snowRole).toBe(role || null);
    }
    expect((await request(instance).patch(`/api/equipment/${asset}`).send({ name: "Renamed fixture" })).body.snowRole).toBe("plow_truck");
    expect((await request(instance).post("/api/equipment").send({ name: "Clear on create", equipmentType: "truck", snowRole: "" })).body.snowRole).toBeNull();
    expect((await request(app("shop_manager")).patch(`/api/equipment/${asset}`).send({ snowRole: "atv" })).status).toBe(200);
    expect((await request(app("field_manager")).patch(`/api/equipment/${asset}`).send({ snowRole: null })).status).toBe(403);
    expect((await request(instance).patch(`/api/equipment/${asset}`).set("X-Company-Id", b).send({ snowRole: null })).status).toBe(409);
    expect((await request(instance).patch(`/api/equipment/${foreignAsset}`).send({ snowRole: "atv" })).status).toBe(404);
  });
  it("scopes seasonal CRUD to both company and season and never creates a company asset", async () => {
    const instance = app();
    const before = await db.select({ id: equipment.id }).from(equipment).where(eq(equipment.companyId, a));
    const created = await request(instance).post(url()).send(body);
    expect(created.status).toBe(201); expect(created.body).toMatchObject({ ...body, companyId: a, seasonId: latest });
    const id = created.body.id;
    expect((await request(instance).get(url())).body.map((r: { id: string }) => r.id)).toContain(id);
    expect((await request(instance).get(url(early))).body).toEqual([]);
    expect((await request(app("admin", b)).get(url(other))).body).toEqual([]);
    for (const [target, season] of [[instance, early], [app("admin", b), other]] as const) {
      expect((await request(target).patch(itemUrl(id, season)).send({ name: "Wrong scope" })).status).toBe(404);
      expect((await request(target).delete(itemUrl(id, season))).status).toBe(404);
    }
    for (const method of ["get", "post", "patch", "delete"] as const) {
      const path = method === "patch" || method === "delete" ? itemUrl(id, other) : url(other);
      expect((await request(instance)[method](path).send(body)).status).toBe(404);
    }
    const updated = await request(instance).patch(itemUrl(id)).send({ name: "Updated", notes: "", makeModel: "" });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({ name: "Updated", snowRole: "skid_loader", ownership: "rental", notes: null, makeModel: null, rentalVendor: body.rentalVendor });
    expect((await db.select({ id: equipment.id }).from(equipment).where(eq(equipment.companyId, a)))).toEqual(before);
    expect((await request(instance).delete(itemUrl(id))).status).toBe(204);
    expect((await request(instance).delete(itemUrl(id))).status).toBe(404);
    const collectionItem = await request(instance).post(url()).send(body);
    expect((await request(instance).patch(url()).send({ id: collectionItem.body.id, notes: "Collection update" })).body.notes).toBe("Collection update");
    expect((await request(instance).delete(url()).send({ id: collectionItem.body.id })).status).toBe(204);
    expect((await request(instance).patch(url()).send({ name: "No id" })).status).toBe(400);
    expect((await request(instance).delete(url()).send({})).status).toBe(400);
  });
  it("rejects server-owned identities, invalid dates, empty required fields and unvalidated subcontractor IDs", async () => {
    const instance = app();
    for (const change of [{ companyId: b }, { seasonId: other }, { name: " " }, { snowRole: "" },
      { ownership: "" }, { rentalFrom: "2026-02-30" }, { rentalFrom: "2027-03-01" }]) {
      expect((await request(instance).post(url()).send({ ...body, ...change })).status).toBe(400);
    }
    // SN2 validates directory references instead of rejecting every non-null ID.
    expect((await request(instance).post(url()).send({ ...body, subcontractorId: foreignAsset })).status).toBe(422);
    const created = await request(instance).post(url()).send({ ...body, rentalFrom: "", rentalTo: "", makeModel: "", ownership: "subcontractor", subcontractorId: "" });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ ownership: "subcontractor", subcontractorId: null, makeModel: null, rentalFrom: null, rentalTo: null });
    const rental = await request(instance).post(url()).send(body);
    expect((await request(instance).patch(itemUrl(rental.body.id)).send({ rentalFrom: "2027-03-01" })).status).toBe(400);
    expect((await request(instance).patch(itemUrl(rental.body.id)).send({ seasonId: early })).status).toBe(400);
    expect((await request(instance).post("/api/snow/season-equipment").send(body)).status).toBe(400);
    expect((await request(instance).get(url(undated))).status).toBe(404);
  });
  it("enforces Snow roles and stale company guards without widening generic equipment access", async () => {
    for (const role of ["admin", "office", "field_manager", "account_manager"]) {
      expect((await request(app(role)).get("/api/snow/season")).status).toBe(200);
      const response = await request(app(role)).get("/api/snow/equipment");
      expect(response.status).toBe(200);
      expect(response.body.every((row: { id: string }) => row.id !== foreignAsset)).toBe(true);
      expect(response.body[0]).not.toHaveProperty("notes");
      expect(response.body[0]).not.toHaveProperty("profilePhotoPath");
    }
    for (const role of ["field", "shop_manager"]) expect((await request(app(role)).get(url())).status).toBe(403);
    expect((await request(app("admin", null)).get(url())).status).toBe(403);
    expect((await request(app("admin", a, false)).get(url())).status).toBe(401);
    for (const method of ["post", "patch", "delete"] as const) {
      expect((await request(app("field_manager"))[method](method === "post" ? url() : itemUrl("anything")).send(body)).status).toBe(403);
    }
    for (const method of ["get", "post", "patch", "delete"] as const) {
      expect((await request(app())[method](method === "patch" || method === "delete" ? itemUrl("anything") : url())
        .set("X-Company-Id", b).send(body)).status).toBe(409);
    }
  });
  it("database constraints reject invalid/null roles and cross-company season links", async () => {
    for (const data of [
      { companyId: a, seasonId: other, name: "Wrong company", snowRole: "atv", ownership: "rental" },
      { companyId: a, seasonId: latest, name: "Bad role", snowRole: "tractor", ownership: "rental" },
      { companyId: a, seasonId: latest, name: "No role", snowRole: null, ownership: "rental" },
      { companyId: a, seasonId: latest, name: "No ownership", snowRole: "atv", ownership: null },
    ]) {
      await expect(db.insert(snowSeasonEquipment).values(data as typeof snowSeasonEquipment.$inferInsert)).rejects.toThrow();
    }
    await expect(db.update(equipment).set({ snowRole: "tractor" as "atv" }).where(eq(equipment.id, asset))).rejects.toThrow();
  });
});
