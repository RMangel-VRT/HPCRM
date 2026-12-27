import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  companies, companyDocuments, equipment, equipmentMeterChecks, equipmentReadings, equipmentServiceRecords,
  equipmentServiceTasks, insertEquipmentSchema, users, pool as schemaPool,
} from "@workspace/db";
import { db, pool } from "../db";
import { registerShopRoutes } from "./shop";
import { recordReading } from "../services/equipmentReadings";

const a = `eq1-${randomUUID()}`, b = `eq1-${randomUUID()}`, actor = `eq1-${randomUUID()}`;
const truck = randomUUID(), mower = randomUUID(), trailer = randomUUID(), retired = randomUUID(), foreign = randomUUID();
const insurance = randomUUID(), foreignDoc = randomUUID(), taxDoc = randomUUID(), archivedDoc = randomUUID();

function app(role = "admin", companyId = a, authenticated = true) {
  const instance = express();
  instance.use(express.json());
  instance.use((req, _res, next) => {
    Object.assign(req, { isAuthenticated: () => authenticated,
      user: { id: actor, activeCompanyId: companyId, activeRole: role } });
    next();
  });
  registerShopRoutes(instance);
  return instance;
}
const api = (role?: string, company?: string) => request(app(role, company));
const readingsOf = (id: string) => db.select().from(equipmentReadings).where(eq(equipmentReadings.equipmentId, id));
const unitRow = async (id: string) => (await db.select().from(equipment).where(eq(equipment.id, id)))[0];
const read = (equipmentId: string, value: number, readOn: string, extra: Record<string, unknown> = {}) =>
  db.transaction(tx => recordReading(tx, {
    companyId: a, equipmentId, value, readOn, source: "job", createdById: actor, actorRole: "admin", ...extra,
  }));

describe("EQ1 real database", () => {
  beforeAll(async () => {
    const ddl = readFileSync(new URL("../../../../.migration-backup/migrations/0135_equipment_foundation.sql", import.meta.url), "utf8");
    await db.execute(sql.raw(ddl));
    await db.insert(companies).values([{ id: a, name: "Disposable EQ1 A", slug: a }, { id: b, name: "Disposable EQ1 B", slug: b }]);
    await db.insert(users).values({ id: actor, name: "EQ1 fixture", email: `${actor}@example.invalid`, passwordHash: "x" });
    await db.insert(equipment).values([
      { id: truck, companyId: a, name: "Fixture truck", equipmentType: "truck" },
      { id: mower, companyId: a, name: "Fixture mower", equipmentType: "mower" },
      { id: trailer, companyId: a, name: "Fixture trailer", equipmentType: "trailer" },
      { id: retired, companyId: a, name: "Fixture retired", equipmentType: "truck", status: "retired" },
      { id: foreign, companyId: b, name: "Foreign truck", equipmentType: "truck" },
    ]);
    await db.insert(companyDocuments).values([
      { id: insurance, companyId: a, name: "Fixture auto policy", category: "insurance", expiresOn: "2027-05-01" },
      { id: taxDoc, companyId: a, name: "Fixture tax", category: "tax" },
      { id: archivedDoc, companyId: a, name: "Fixture old policy", category: "insurance", archivedAt: new Date() },
      { id: foreignDoc, companyId: b, name: "Foreign policy", category: "insurance" },
    ]);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-26T19:00:00Z"));
  });
  afterAll(async () => {
    vi.useRealTimers();
    await db.delete(companies).where(inArray(companies.id, [a, b]));
    await db.delete(users).where(eq(users.id, actor));
    await Promise.all([pool.end(), schemaPool.end()]);
  });

  it("enforces sign-in, roles and the active company", async () => {
    await request(app("admin", a, false)).get("/api/shop/plans").expect(401);
    for (const role of ["field", "field_manager", "crew_supervisor", "mapping"]) await api(role).get("/api/shop/plans").expect(403);
    await api().get("/api/shop/settings").set("X-Company-Id", b).expect(409);
    const ok = await api("account_manager").get("/api/shop/settings").expect(200);
    expect(ok.headers["cache-control"]).toBe("private, no-store");
    await api("shop_manager").get("/api/shop/settings").expect(200);
    await api("shop_manager").patch("/api/shop/settings").send({ shopRateCents: 1 }).expect(403);
    await api("office").post("/api/shop/meter-check").send({ readings: [] }).expect(403);
    await api("office").get("/api/shop/meter-check").expect(200);
  });

  it("returns default settings and reads the policy document live", async () => {
    expect((await api().get("/api/shop/settings")).body).toMatchObject({
      shopRateCents: 4500, meterCheckDays: 14, autoPolicyDocumentId: null, policyDocument: null,
    });
    for (const id of [foreignDoc, taxDoc, archivedDoc, "missing"]) {
      await api().patch("/api/shop/settings").send({ autoPolicyDocumentId: id }).expect(422);
    }
    await api().patch("/api/shop/settings").send({ autoPolicyDocumentId: insurance, tollAccountNumber: "T-1" }).expect(200);
    await db.update(companyDocuments).set({ expiresOn: "2028-05-01" }).where(eq(companyDocuments.id, insurance));
    const saved = await api("office").patch("/api/shop/settings").send({ shopRateCents: 5000 }).expect(200);
    expect(saved.body).toMatchObject({ shopRateCents: 5000, meterCheckDays: 14, tollAccountNumber: "T-1",
      policyDocument: { id: insurance, name: "Fixture auto policy", expiresOn: "2028-05-01" } });
    expect((await api().patch("/api/shop/settings").send({ autoPolicyDocumentId: "" })).body.autoPolicyDocumentId).toBeNull();
    expect((await api(undefined, b).get("/api/shop/settings")).body).toMatchObject({ shopRateCents: 4500, tollAccountNumber: null });
  });

  it("creates default plans once, even for simultaneous first reads, and never again", async () => {
    const [first, second] = await Promise.all([api().get("/api/shop/plans"), api().get("/api/shop/schedule")]);
    expect([first.status, second.status]).toEqual([200, 200]);
    const rows = () => db.select().from(equipmentServiceTasks).where(eq(equipmentServiceTasks.companyId, a));
    expect(await rows()).toHaveLength(19);
    // A custom task posted as a company's very first call still gets the defaults.
    await api(undefined, b).post("/api/shop/plans").send({ equipmentType: "truck", name: "Wash", everyMonths: 1, everyMeter: "" }).expect(201);
    expect((await api(undefined, b).get("/api/shop/plans")).body).toHaveLength(20);
    for (const row of await rows()) await api().delete(`/api/shop/plans/${row.id}`).expect(204);
    expect((await api().get("/api/shop/plans")).body).toEqual([]);
    await api().get("/api/shop/schedule").expect(200);
    expect(await rows()).toHaveLength(19);
    await db.update(equipmentServiceTasks).set({ archivedAt: null }).where(eq(equipmentServiceTasks.companyId, a));
  });

  it("edits plans without leaking across companies or losing both limits", async () => {
    const mine = (await api().get("/api/shop/plans")).body.find((t: { defaultKey: string }) => t.defaultKey === "oil");
    const theirs = (await api(undefined, b).get("/api/shop/plans")).body[0];
    await api().patch(`/api/shop/plans/${theirs.id}`).send({ name: "Taken" }).expect(404);
    await api().delete(`/api/shop/plans/${theirs.id}`).expect(404);
    await api().post("/api/shop/plans").send({ equipmentType: "truck", name: "No limit" }).expect(400);
    await api().patch(`/api/shop/plans/${mine.id}`).send({ everyMeter: "", everyMonths: "" }).expect(400);
    const renamed = await api("shop_manager").patch(`/api/shop/plans/${mine.id}`).send({ name: "Renamed" }).expect(200);
    expect(renamed.body).toMatchObject({ name: "Renamed", everyMeter: mine.everyMeter, everyMonths: mine.everyMonths });
    await api().patch(`/api/shop/plans/${mine.id}`).send({ name: mine.name }).expect(200);
  });

  it("writes readings through one guarded writer and mirrors the newest", async () => {
    await read(truck, 61_200, "2026-01-12");
    await expect(read(truck, 75_100, "2026-12-12")).rejects.toMatchObject({ status: 409, code: "READING_JUMP" });
    await read(truck, 75_100, "2026-12-12", { confirmJump: true });
    expect((await unitRow(truck)).currentMileage).toBe(75_100);
    await expect(read(truck, 75_000, "2026-12-13")).rejects.toMatchObject({ code: "READING_BELOW_LAST" });
    await expect(read(truck, 75_200, "2026-12-11")).rejects.toThrow("before the last reading");
    await expect(read(truck, 75_200, "2026-12-27")).rejects.toThrow("future");
    await expect(read(trailer, 1, "2026-12-01")).rejects.toThrow("no meter");
    await expect(read(foreign, 1, "2026-12-01")).rejects.toMatchObject({ status: 404 });
    const correction = { source: "correction", note: "Typo" };
    await expect(read(truck, 70_000, "2026-12-12", { ...correction, actorRole: "shop_manager" })).rejects.toMatchObject({ status: 403 });
    await expect(read(truck, 70_000, "2026-12-12", { source: "correction" })).rejects.toThrow("note");
    expect(await readingsOf(truck)).toHaveLength(2);
    expect(await readingsOf(foreign)).toHaveLength(0);
  });

  it("sets baselines only for this company's unit and matching tasks", async () => {
    const plans = (await api().get("/api/shop/plans")).body as { id: string; equipmentType: string; defaultKey: string }[];
    const oil = plans.find(t => t.equipmentType === "truck" && t.defaultKey === "oil")!;
    const mowerOil = plans.find(t => t.equipmentType === "mower" && t.defaultKey === "oil")!;
    const theirs = (await api(undefined, b).get("/api/shop/plans")).body.find((t: { equipmentType: string }) => t.equipmentType === "truck");
    const url = `/api/shop/equipment/${truck}/baselines`;
    const one = (taskId: string, doneOn = "2026-10-06") => ({ baselines: [{ taskId, doneOn, meterValue: 72_400 }] });
    await api().post(`/api/shop/equipment/${foreign}/baselines`).send(one(oil.id)).expect(404);
    await api().post(url).send(one(theirs.id)).expect(422);
    await api().post(url).send(one(mowerOil.id)).expect(422);
    await api().post(url).send(one(oil.id, "2026-12-27")).expect(422);
    await api().post(url).send(one(oil.id, "2026-12-01")).expect(201);
    await api("office").post(url).send(one(oil.id)).expect(201);
    const records = await db.select().from(equipmentServiceRecords).where(eq(equipmentServiceRecords.companyId, a));
    expect(records).toMatchObject([{ doneOn: "2026-10-06", meterValue: 72_400, source: "baseline" }]);

    const schedule = (await api().get("/api/shop/schedule").expect(200)).body as any[];
    expect(schedule.map(u => u.id).sort()).toEqual([truck, mower, trailer].sort());
    const row = schedule.find(u => u.id === truck);
    expect(row.estimate).toMatchObject({ value: 75_683, estimated: true });
    expect(row.nextService).toMatchObject({ dueDate: "2027-02-06", state: "ok",
      tasks: [{ taskId: oil.id, limit: "meter", dueAt: 77_400 }] });
    expect(row.needsStart).toHaveLength(3);
    expect(schedule.find(u => u.id === trailer)).toMatchObject({ meterType: "none", estimate: null, nextService: null });
  });

  it("saves a meter check whole or not at all", async () => {
    const post = (readings: unknown[], extra = {}) => api("shop_manager").post("/api/shop/meter-check").send({ readings, ...extra });
    const before = (await api().get("/api/shop/meter-check")).body;
    expect(before).toMatchObject({ lastCheck: null, nextDueOn: "2026-12-26" });
    expect(before.units.map((u: { id: string }) => u.id)).toEqual([truck]);
    expect(before.stored.map((u: { id: string }) => u.id)).toEqual([mower]);
    expect(before.units[0]).toMatchObject({ lastReading: { value: 75_100 }, estimate: { value: 75_683 } });
    await post([{ equipmentId: truck, value: "" }, { equipmentId: mower, value: null }]).expect(400);
    for (const [bad, name] of [
      [{ equipmentId: trailer, value: 5 }, "Fixture trailer"],
      [{ equipmentId: retired, value: 5 }, "Fixture retired"],
      [{ equipmentId: mower, value: "abc" }, "Fixture mower"],
    ] as const) {
      const failed = await post([{ equipmentId: truck, value: 75_200 }, bad]);
      expect(failed.status).toBeGreaterThanOrEqual(400);
      expect(failed.body.message).toContain(name);
    }
    await post([{ equipmentId: truck, value: 75_200 }, { equipmentId: foreign, value: 1 }]).expect(404);
    const jump = await post([{ equipmentId: truck, value: 80_000 }]).expect(409);
    expect(jump.body).toMatchObject({ code: "READING_JUMP", equipmentId: truck });
    expect(await readingsOf(truck)).toHaveLength(2);
    expect(await db.select().from(equipmentMeterChecks).where(eq(equipmentMeterChecks.companyId, a))).toHaveLength(0);

    await post([{ equipmentId: truck, value: 80_000 }, { equipmentId: mower, value: 41.25 }], { confirmJump: true }).expect(201);
    expect((await unitRow(truck)).currentMileage).toBe(80_000);
    expect((await unitRow(mower)).currentHours).toBeCloseTo(41.3);
    expect((await api().get("/api/shop/meter-check")).body).toMatchObject({
      lastCheck: { doneOn: "2026-12-26" }, nextDueOn: "2027-01-09",
    });
    await read(truck, 70_000, "2026-12-26", { source: "correction", note: "Replaced cluster" });
    expect((await unitRow(truck)).currentMileage).toBe(70_000);
    const [row] = (await api().get("/api/shop/meter-check")).body.units;
    expect(row.estimate).toMatchObject({ value: 70_000, estimated: false });
    expect(await db.select().from(equipmentReadings).where(and(eq(equipmentReadings.companyId, b)))).toHaveLength(0);
  });

  it("keeps the new columns out of the legacy equipment routes", () => {
    const parsed = insertEquipmentSchema.omit({ companyId: true }).partial()
      .parse({ name: "x", purchasePriceCents: 1, replacementDecision: "replace", meterType: "hours", tollOnAccount: true });
    for (const key of ["purchasePriceCents", "replacementDecision", "meterType", "tollOnAccount"]) expect(parsed).not.toHaveProperty(key);
  });
});
