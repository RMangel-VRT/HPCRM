import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { insertEquipmentSchema } from "@workspace/db";
import { pickProvided } from "../lib/patchBody";
import { validateEquipmentSnowRole } from "../lib/snowEquipmentValidation";

// Execute the actual route registration, without unrelated CRM startup jobs.
const source = readFileSync(new URL("./routes.ts", import.meta.url), "utf8");
const start = source.indexOf('  app.patch("/api/equipment/:id",');
const end = source.indexOf('  app.delete("/api/equipment/:id",', start);
if (start < 0 || end < 0) throw new Error("Equipment PATCH registration not found");
const mount = new Function("app", "validateEquipmentSnowRole", "canEditEquipment", "canRetireOrDeleteEquipment",
  "insertEquipmentSchema", "pickProvided", "ObjectStorageService", "setObjectAclPolicy", "ObjectAccessGroupType", "ObjectPermission", "storage",
  transformSync(source.slice(start, end), { loader: "ts", target: "es2022" }).code);
const storage = { updateEquipment: vi.fn(), getEquipmentById: vi.fn() };
const getObject = vi.fn(), setAcl = vi.fn();
let role: string, authenticated: boolean, record: Record<string, unknown>;
let app: ReturnType<typeof express>;

beforeEach(() => {
  vi.resetAllMocks();
  role = "admin"; authenticated = true;
  record = { id: "truck", companyId: "company", name: "Plow 3", status: "retired", notes: "Keep", snowRole: null,
    registrationExpiration: new Date("2027-10-31"), profilePhotoPath: null };
  storage.updateEquipment.mockImplementation(async (_id, companyId, updates) => companyId === record.companyId
    ? (record = { ...record, ...updates }) : undefined);
  storage.getEquipmentById.mockImplementation(async (_id, companyId) => companyId === record.companyId ? record : undefined);
  getObject.mockResolvedValue("photo"); setAcl.mockResolvedValue(undefined);
  app = express(); app.use(express.json());
  app.use((req, _res, next) => {
    req.isAuthenticated = (() => authenticated) as typeof req.isAuthenticated;
    req.user = { id: "actor", activeCompanyId: "company", activeRole: role } as Express.User;
    next();
  });
  mount(app, validateEquipmentSnowRole, (r: string) => ["admin", "office", "shop_manager"].includes(r),
    (r: string) => ["admin", "shop_manager"].includes(r), insertEquipmentSchema, pickProvided,
    class { getObjectEntityFile = getObject; }, setAcl, { COMPANY_MEMBER: "company_member" }, { READ: "read" }, storage);
});

describe("equipment PATCH", () => {
  it.each(["registrationExpiration", "insuranceExpiration", "purchaseDate", "warrantyExpiration"])(
    "coerces, retains and clears %s without changing its calendar day", async field => {
      const saved = await request(app).patch("/api/equipment/truck").send({
        [field]: "2027-10-31", name: "Truck 14", equipmentType: "truck", status: "in_repair", notes: "Updated",
      }).expect(200);
      expect(storage.updateEquipment.mock.calls[0][2][field]).toBeInstanceOf(Date);
      expect(saved.body[field]).toBe("2027-10-31T00:00:00.000Z");
      const sparse = await request(app).patch("/api/equipment/truck").send({ notes: "Again" }).expect(200);
      expect(sparse.body[field]).toBe(saved.body[field]);
      expect(sparse.body.status).toBe("in_repair");
      expect(storage.updateEquipment.mock.calls[1][2]).toEqual({ notes: "Again" });
      const cleared = await request(app).patch("/api/equipment/truck").send({ [field]: null }).expect(200);
      expect(cleared.body[field]).toBeNull();
    });

  it("preserves retirement and other fields for snow-role-only and photo-only patches", async () => {
    await request(app).patch("/api/equipment/truck").send({ snowRole: "plow_truck" }).expect(200);
    expect(storage.updateEquipment.mock.calls[0][2]).toEqual({ snowRole: "plow_truck" });
    await request(app).patch("/api/equipment/truck").send({ profilePhotoPath: "/objects/photo" }).expect(200);
    expect(storage.updateEquipment.mock.calls[1][2]).toEqual({ profilePhotoPath: "/objects/photo" });
    expect(getObject).toHaveBeenCalledWith("/objects/photo");
    expect(setAcl).toHaveBeenCalledWith("photo", {
      owner: "actor", visibility: "private",
      aclRules: [{ group: { type: "company_member", id: "company" }, permission: "read" }],
    });
    const removed = await request(app).patch("/api/equipment/truck").send({ profilePhotoPath: null }).expect(200);
    expect(storage.updateEquipment.mock.calls[2][2]).toEqual({ profilePhotoPath: null });
    expect(getObject).toHaveBeenCalledTimes(1);
    expect(removed.body).toMatchObject({ status: "retired", notes: "Keep", snowRole: "plow_truck",
      profilePhotoPath: null, registrationExpiration: "2027-10-31T00:00:00.000Z" });
  });

  it.each([{ year: "abc" }, { registrationExpiration: "not-a-date" }, { snowRole: "unknown" }, { status: "unknown" }])(
    "rejects invalid input with 400, not 500: %j", async body => {
      const result = await request(app).patch("/api/equipment/truck").send(body).expect(400);
      expect(result.body.message).toBeTruthy();
      expect(storage.updateEquipment).not.toHaveBeenCalled();
      expect(setAcl).not.toHaveBeenCalled();
    });

  it("strips client identity and ownership and returns a scoped unchanged record for no-op bodies", async () => {
    await request(app).patch("/api/equipment/truck").send({ id: "foreign", companyId: "foreign", name: "Truck 14" }).expect(200);
    expect(storage.updateEquipment).toHaveBeenCalledWith("truck", "company", { name: "Truck 14" });
    storage.updateEquipment.mockClear();
    for (const body of [{}, { companyId: "foreign", id: "foreign", createdAt: "2020-01-01" }]) {
      const result = await request(app).patch("/api/equipment/truck").send(body).expect(200);
      expect(result.body).toMatchObject({ id: "truck", companyId: "company", status: "retired", name: "Truck 14" });
    }
    expect(storage.getEquipmentById).toHaveBeenCalledWith("truck", "company");
    expect(storage.updateEquipment).not.toHaveBeenCalled();
  });

  it("keeps auth, editing, retirement, missing-record and company boundaries", async () => {
    authenticated = false;
    await request(app).patch("/api/equipment/truck").send({ name: "No" }).expect(401);
    authenticated = true; role = "field";
    await request(app).patch("/api/equipment/truck").send({ name: "No" }).expect(403);
    role = "office";
    await request(app).patch("/api/equipment/truck").send({ status: "retired" }).expect(403);
    await request(app).patch("/api/equipment/truck").set("X-Company-Id", "foreign").send({ snowRole: null }).expect(409);
    expect(storage.updateEquipment).not.toHaveBeenCalled();
    role = "shop_manager";
    await request(app).patch("/api/equipment/truck").send({ status: "retired" }).expect(200);
    record.companyId = "foreign";
    await request(app).patch("/api/equipment/truck").send({ name: "No" }).expect(404);
    await request(app).patch("/api/equipment/truck").send({}).expect(404);
  });

  it.skipIf(process.env.EQUIPMENT_DB_TEST !== "1")("round-trips all dates through the production storage methods and PostgreSQL", async () => {
    const { db, pool } = await import("../db");
    const { equipment, seasons, snowTeams, snowTeamEquipment } = await import("@workspace/db");
    const { listSnowTeams } = await import("../services/snowTeams");
    const { and, eq, sql } = await import("drizzle-orm");
    const storageSource = readFileSync(new URL("../storage.ts", import.meta.url), "utf8");
    const methods = ["getEquipmentById", "updateEquipment"].map(name => {
      const match = storageSource.match(new RegExp(`  async ${name}\\([^]*?\\n  \\}`));
      if (!match) throw new Error(`Production storage method ${name} not found`);
      return match[0];
    });
    const createStore = new Function("db", "equipment", "and", "eq",
      `return ${transformSync(`({${methods.join(",")}})`, { loader: "ts", target: "es2022" }).code}`);
    try {
      await db.transaction(async tx => {
        await tx.execute(sql`CREATE TEMP TABLE equipment (LIKE public.equipment INCLUDING DEFAULTS) ON COMMIT DROP`);
        await tx.insert(equipment).values({ id: "truck", companyId: "company", name: "Plow 3",
          equipmentType: "truck", status: "retired", notes: "Original", year: 2017, make: "Chevrolet", model: "2500", licensePlate: "ABC-123" });
        const productionStore = createStore(tx, equipment, and, eq);
        const instance = express(); instance.use(express.json());
        instance.use((req, _res, next) => {
          Object.assign(req, { isAuthenticated: () => true, user: { id: "actor", activeCompanyId: "company", activeRole: "admin" } });
          next();
        });
        mount(instance, validateEquipmentSnowRole, () => true, () => true, insertEquipmentSchema, pickProvided,
          class { getObjectEntityFile = getObject; }, setAcl, { COMPANY_MEMBER: "company_member" }, { READ: "read" }, productionStore);
        const dates = { registrationExpiration: "2027-10-31", insuranceExpiration: "2027-11-07",
          purchaseDate: "2028-02-29", warrantyExpiration: "2027-03-14" };
        await request(instance).patch("/api/equipment/truck").send({ ...dates, name: "Truck 14", notes: "Changed" }).expect(200);
        for (const change of [{ snowRole: "plow_truck" }, { profilePhotoPath: "/objects/photo" }, { profilePhotoPath: null }, {}]) {
          const response = await request(instance).patch("/api/equipment/truck").send(change).expect(200);
          expect(response.body).toMatchObject({ name: "Truck 14", status: "retired", notes: "Changed" });
        }
        // Read from storage again, rather than trusting the PATCH response.
        const reloaded = await productionStore.getEquipmentById("truck", "company");
        for (const [field, day] of Object.entries(dates)) expect(reloaded[field].toISOString().slice(0, 10)).toBe(day);
        expect(await productionStore.getEquipmentById("truck", "foreign")).toBeUndefined();
        for (const table of ["seasons", "snow_teams", "snow_team_members", "snow_team_equipment", "snow_people",
          "snow_season_equipment", "subcontractors", "snow_team_stops"]) {
          await tx.execute(sql.raw(`CREATE TEMP TABLE ${table} (LIKE public.${table} INCLUDING DEFAULTS) ON COMMIT DROP`));
        }
        await tx.insert(seasons).values({ id: "season", companyId: "company", name: "Winter",
          startDate: "2026-10-01", endDate: "2027-05-31" });
        await tx.insert(snowTeams).values({ id: "team", companyId: "company", seasonId: "season",
          name: "Crew", kind: "crew", leaderPersonId: "person", methods: ["plow"] });
        await tx.insert(snowTeamEquipment).values({ id: "assignment", companyId: "company", teamId: "team", equipmentId: "truck" });
        const teams = await listSnowTeams("company", "season", tx);
        expect(teams[0].equipment[0]).toMatchObject({ id: "assignment", equipmentId: "truck", name: "Truck 14",
          ownership: "owned", status: "retired", year: 2017, make: "Chevrolet", model: "2500", licensePlate: "ABC-123" });
        await request(instance).patch("/api/equipment/truck").send(Object.fromEntries(Object.keys(dates).map(key => [key, null]))).expect(200);
        const cleared = await productionStore.getEquipmentById("truck", "company");
        for (const key of Object.keys(dates)) expect(cleared[key]).toBeNull();
      });
    } finally {
      await pool.end();
    }
  });
});
