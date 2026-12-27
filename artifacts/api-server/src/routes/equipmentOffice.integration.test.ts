/** EQ5 against real PostgreSQL, with disposable companies that are removed afterwards. */
import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, like } from "drizzle-orm";
import {
  companies, companyDocuments, companyUsers, equipment, equipmentFiles, equipmentSettings, equipmentTickets, flags,
  seasons, shopJobs,
  snowPeople, snowTeamEquipment, snowTeams, users, pool as schemaPool,
} from "@workspace/db";
import { db, pool } from "../db";
import { registerEquipmentOfficeRoutes } from "./equipmentOffice";
import { registerShopRoutes } from "./shop";
import { listSnowTeams } from "../services/snowTeams";
import { equipmentExport } from "../services/equipmentOffice";
import { copyLegacyEquipmentTickets } from "../services/legacyEquipmentCopy";
import { reconcileEquipmentRegistrationFlags } from "../lib/equipmentRegistrationFlags";

const a = `eq5-${randomUUID()}`, b = `eq5-${randomUUID()}`, actor = `eq5-${randomUUID()}`;
const truck = randomUUID(), foreign = randomUUID(), season = randomUUID(), person = randomUUID(), team = randomUUID();
const policy = randomUUID();
const reconcile = vi.fn(), protectPhoto = vi.fn(async () => {});

function app(role = "admin", companyId = a, authenticated = true) {
  const instance = express();
  instance.use(express.json());
  instance.use((req, _res, next) => {
    Object.assign(req, { isAuthenticated: () => authenticated, user: { id: actor, activeCompanyId: companyId, activeRole: role } });
    next();
  });
  registerEquipmentOfficeRoutes(instance, { reconcile, protectPhoto });
  registerShopRoutes(instance);
  return instance;
}
const api = (role?: string, company?: string) => request(app(role, company));
const row = async (id: string) => (await db.select().from(equipment).where(eq(equipment.id, id)))[0];
const newUnit = async (over: Record<string, unknown> = {}) =>
  (await api().post("/api/equipment").send({ name: "Unit", equipmentType: "trailer", ...over }).expect(201)).body as { id: string };
const openFlags = () => db.select().from(flags).where(and(eq(flags.companyId, a), like(flags.sourceKey, "equipment-reg:%"),
  eq(flags.status, "new")));

describe("EQ5 real database", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    await db.insert(companies).values([{ id: a, name: "Disposable EQ5 A", slug: a }, { id: b, name: "Disposable EQ5 B", slug: b }]);
    await db.insert(users).values({ id: actor, name: "EQ5 fixture", email: `${actor}@example.invalid`, passwordHash: "x" });
    await db.insert(companyUsers).values({ companyId: a, userId: actor, role: "admin", status: "active" });
    await db.insert(equipment).values([
      { id: truck, companyId: a, name: "Truck fixture", equipmentType: "truck", snowRole: "plow_truck", licensePlate: "SMP-1" },
      { id: foreign, companyId: b, name: "Foreign fixture", equipmentType: "truck" },
    ]);
    await db.insert(seasons).values({ id: season, companyId: a, name: "Winter fixture", startDate: "2026-10-01", endDate: "2099-04-30" });
    await db.insert(snowPeople).values({ id: person, companyId: a, name: "Plow lead" });
    await db.insert(snowTeams).values({ id: team, companyId: a, seasonId: season, name: "Team North", kind: "crew",
      leaderPersonId: person, methods: ["plow"] });
    await db.insert(snowTeamEquipment).values({ companyId: a, teamId: team, equipmentId: truck });
    await db.insert(companyDocuments).values({ id: policy, companyId: a, name: "Auto policy", category: "insurance",
      expiresOn: "2099-06-30" });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-26T19:00:00Z"));
  });
  afterAll(async () => {
    vi.useRealTimers();
    await db.delete(snowTeams).where(eq(snowTeams.companyId, a));
    await db.delete(companies).where(inArray(companies.id, [a, b]));
    await db.delete(users).where(eq(users.id, actor));
    await Promise.all([pool.end(), schemaPool.end()]);
  });

  it("keeps sign-in, role and company boundaries", async () => {
    await request(app("admin", a, false)).patch(`/api/equipment/${truck}`).send({ name: "No" }).expect(401);
    await api("field").patch(`/api/equipment/${truck}`).send({ name: "No" }).expect(403);
    await api().patch(`/api/equipment/${truck}`).set("X-Company-Id", b).send({ snowRole: null }).expect(409);
    await api().patch(`/api/equipment/${foreign}`).send({ name: "No" }).expect(404);
    await api().post(`/api/equipment/${foreign}/retire`).send({ date: "2026-12-26" }).expect(404);
    await api().delete(`/api/equipment/${foreign}`).expect(404);
    await api().get(`/api/equipment/${foreign}/summary`).expect(404);
    await api().patch(`/api/equipment/${truck}`).send({ assignedToId: "someone-else" }).expect(422);
    // An account manager acts as admin.
    await api("account_manager").patch(`/api/equipment/${truck}`).send({ lienHolder: "Bank" }).expect(200);
  });

  it("refuses the shop manager every office field, page and action, and takes identification and the fuel card", async () => {
    const officeValues = {
      licensePlate: "X", registrationState: "CO", registrationExpiration: "2027-01-01", tollOnAccount: true,
      tollTransponder: "1", purchaseDate: "2020-01-01", purchasedFrom: "Dealer", purchasePriceCents: 1,
      currentValueCents: 1, lienHolder: "Bank", titleHolder: "Us", replacementDecision: "keep",
    };
    for (const [field, value] of Object.entries(officeValues)) {
      await api("shop_manager").patch(`/api/equipment/${truck}`).send({ [field]: value }).expect(403);
      await api("shop_manager").patch(`/api/equipment/${truck}`).send({ [field]: null }).expect(403);
    }
    await api("shop_manager").post("/api/equipment").send({ name: "X", equipmentType: "truck", licensePlate: "Y" }).expect(403);
    for (const path of ["/api/equipment-overview", "/api/equipment-renewals", "/api/equipment-accounts"]) {
      await api("shop_manager").get(path).expect(403);
    }
    await api("shop_manager").patch("/api/shop/settings").send({ shopRateCents: 1 }).expect(403);
    await api("shop_manager").post(`/api/equipment/${truck}/retire`).send({ date: "2026-12-26" }).expect(403);
    await api("shop_manager").post(`/api/equipment/${truck}/restore`).expect(403);
    await api("shop_manager").delete(`/api/equipment/${truck}`).expect(403);
    await api("office").delete(`/api/equipment/${truck}`).expect(403);

    const saved = await api("shop_manager").patch(`/api/equipment/${truck}`)
      .send({ serialNumber: "VIN1", fuelCard: "Card 11", gvwrLbs: 14000, notes: "Seen", shopOpinion: "replace", assignedToId: actor })
      .expect(200);
    expect(saved.body).toMatchObject({ fuelCard: "Card 11", serialNumber: "VIN1", shopOpinion: "replace", shopOpinionById: actor });
    expect(saved.body.shopOpinionAt).toBeTruthy();
    await api("office").patch(`/api/equipment/${truck}`).send({ shopOpinion: "keep" }).expect(403);
    await api("shop_manager").get("/api/shop/counts").expect(200).expect(res => expect(res.body.renewalsDue).toBeUndefined());
  });

  it("rejects readings, retired columns, server columns and retiring by PATCH", async () => {
    for (const body of [{ currentMileage: 1 }, { currentHours: null }, { serviceMileageInterval: 1 }, { serviceHoursInterval: 1 },
      { lastServiceDate: "2026-01-01" }, { insuranceExpiration: null }, { currentValueAsOf: "2020-01-01" }, { retiredOn: "2020-01-01" },
      { status: "retired" }, { status: "unknown" }, { year: "abc" }, { registrationExpiration: "not-a-date" }, { snowRole: "unknown" }]) {
      await api().patch(`/api/equipment/${truck}`).send(body).expect(400);
    }
    await api().post("/api/equipment").send({ name: "X", equipmentType: "truck", currentMileage: 5 }).expect(400);
    await api().post("/api/equipment").send({ name: "X", equipmentType: "truck", status: "retired" }).expect(400);
    expect((await row(truck)).currentMileage).toBeNull();
  });

  it("saves sparse edits without defaults, keeps calendar days and sets the value date", async () => {
    await api().patch(`/api/equipment/${truck}`).send({ status: "in_repair" }).expect(200);
    const dates = { registrationExpiration: "2026-12-19", purchaseDate: "2028-02-29", warrantyExpiration: "2027-03-14" };
    const saved = await api("office").patch(`/api/equipment/${truck}`).send({ ...dates, currentValueCents: 500_000 }).expect(200);
    for (const [field, value] of Object.entries(dates)) expect(saved.body[field]).toBe(`${value}T00:00:00.000Z`);
    expect(saved.body.currentValueAsOf).toBe("2026-12-26");
    for (const body of [{ snowRole: "plow_truck" }, { profilePhotoPath: "/objects/photo" }, { profilePhotoPath: null }, {},
      { id: "x", companyId: b }, { registrationState: "" }]) {
      const result = await api().patch(`/api/equipment/${truck}`).send(body).expect(200);
      expect(result.body).toMatchObject({ companyId: a, status: "in_repair", lienHolder: "Bank",
        registrationExpiration: "2026-12-19T00:00:00.000Z" });
    }
    expect(protectPhoto).toHaveBeenCalledTimes(1);
    expect(protectPhoto).toHaveBeenCalledWith("/objects/photo", actor, a);
    await api().patch(`/api/equipment/${truck}`).send({ status: "active" }).expect(200);
    expect(reconcile).toHaveBeenCalledWith(a);
  });

  it("raises, resolves and never repeats registration flags", async () => {
    await reconcileEquipmentRegistrationFlags(a);
    expect((await openFlags()).map(f => [f.tag, f.sourceKey]))
      .toEqual([["equipment_renewal", `equipment-reg:${truck}:2026-12-19:expired`]]);
    await db.update(flags).set({ status: "dismissed" }).where(eq(flags.companyId, a));
    await reconcileEquipmentRegistrationFlags(a);
    expect(await openFlags()).toHaveLength(0);
    await api().patch(`/api/equipment/${truck}`).send({ registrationExpiration: "2027-01-05" }).expect(200);
    await reconcileEquipmentRegistrationFlags(a);
    expect(await openFlags()).toHaveLength(1);
    await api().patch(`/api/equipment/${truck}`).send({ licensePlate: "" }).expect(200);
    await reconcileEquipmentRegistrationFlags(a);
    expect(await openFlags()).toHaveLength(0);
    await api().patch(`/api/equipment/${truck}`).send({ licensePlate: "SMP-1", registrationExpiration: "2026-12-19" }).expect(200);
  });

  it("reads the policy date live from the company document and builds the office pages", async () => {
    await db.insert(equipmentSettings).values({ companyId: a, autoPolicyDocumentId: policy, autoPolicyCarrier: "Carrier" });
    const before = (await api("office").get("/api/equipment-overview").expect(200)).body;
    expect(before.needs.policy).toBeNull();
    expect(before.needs.registrations.map((r: any) => [r.unit.id, r.expiresOn, r.daysLeft])).toEqual([[truck, "2026-12-19", -7]]);
    expect(before.needs.tollGaps.map((g: any) => g.unit.id)).toEqual([truck]);
    expect(before.totals).toMatchObject({ fleet: 1, down: 0, overdue: 0, spentCents: 0 });

    await db.update(companyDocuments).set({ expiresOn: "2027-01-10" }).where(eq(companyDocuments.id, policy));
    for (const path of ["/api/equipment-overview", "/api/equipment-renewals", "/api/equipment-accounts"]) {
      const body = (await api().get(path).expect(200)).body;
      expect((body.needs?.policy ?? body.policy).expiresOn).toBe("2027-01-10");
    }
    const shop = (await api("shop_manager").get("/api/shop/settings").expect(200)).body;
    expect(shop.policyDocument.expiresOn).toBe("2027-01-10");
    const summary = (await api("shop_manager").get(`/api/equipment/${truck}/summary`).expect(200)).body;
    expect(summary.snowTeams).toEqual([{ team: "Team North", season: "Winter fixture" }]);
    expect(summary.suggestion.verdict).toBe("new");
    expect(summary.tasks.length).toBe(4);
  });

  it("totals finished work the same on the overview and the unit, and suggests replacement", async () => {
    const unit = await newUnit({ name: "Worn", equipmentType: "truck", year: 2000, currentValueCents: 100_000 });
    await db.insert(shopJobs).values([1, 2].map(n => ({
      companyId: a, equipmentId: unit.id, jobNumber: 900 + n, kind: "repair" as const, title: "Fix", status: "done" as const,
      system: "engine" as const, openedOn: "2026-06-01", downFrom: "2026-06-01", finishedOn: "2026-06-08", otherCostCents: 20_000,
    })));
    const overview = (await api().get("/api/equipment-overview").expect(200)).body;
    const summary = (await api().get(`/api/equipment/${unit.id}/summary`).expect(200)).body;
    expect(overview.totals.spentCents).toBe(40_000);
    expect(summary.figures.totalCents).toBe(40_000);
    expect(overview.needs.replacements.map((r: any) => r.unit.id)).toEqual([unit.id]);
    await api("office").patch(`/api/equipment/${unit.id}`).send({ replacementDecision: "replace" }).expect(200);
    expect((await api().get("/api/equipment-overview")).body.needs.replacements).toEqual([]);
  });

  it("sells, keeps Snow working, and brings back", async () => {
    await api().patch(`/api/equipment/${truck}`).send({ tollOnAccount: true }).expect(200);
    const job = (await api().post("/api/shop/jobs").send({ equipmentId: truck, title: "Leak", canStillBeUsed: true }).expect(201)).body;
    const refused = await api("office").post(`/api/equipment/${truck}/retire`).send({ date: "2026-12-26" }).expect(409);
    expect(refused.body).toMatchObject({ code: "OPEN_JOB", jobNumber: job.jobNumber, jobTitle: "Leak" });
    await api().post(`/api/shop/jobs/${job.id}/cancel`).send({ reason: "Sold" }).expect(200);
    await api().post(`/api/equipment/${truck}/retire`).send({ date: "2027-01-01" }).expect(422);
    await api().patch(`/api/equipment/${truck}`).send({ registrationExpiration: "2027-01-02" }).expect(200);
    await reconcileEquipmentRegistrationFlags(a);
    expect(await openFlags()).toHaveLength(1);
    const retired = await api("office").post(`/api/equipment/${truck}/retire`)
      .send({ date: "2026-12-20", salePriceCents: 100, note: "" }).expect(200);
    expect(retired.body).toMatchObject({ status: "retired", retiredOn: "2026-12-20", salePriceCents: 100, retiredNote: null });
    await api("shop_manager").patch(`/api/equipment/${truck}`).send({ status: "active" }).expect(409);

    const teams = await listSnowTeams(a, season);
    expect(teams[0].equipment[0]).toMatchObject({ equipmentId: truck, status: "retired", name: "Truck fixture" });
    const renewals = (await api().get("/api/equipment-renewals").expect(200)).body;
    expect(renewals.registrations).toEqual([]);
    expect(renewals.tollGaps).toEqual([expect.objectContaining({ stillOn: true })]);
    expect((await api().get("/api/shop/schedule")).body.map((u: any) => u.id)).not.toContain(truck);
    await reconcileEquipmentRegistrationFlags(a);
    expect(await openFlags()).toHaveLength(0);

    const exported = await equipmentExport(a);
    expect(exported.columns.map(c => c.key)).toEqual(expect.arrayContaining(
      ["registrationExpiration", "tollOnAccount", "purchasePrice", "currentValue", "retiredOn"]));
    expect(exported.rows.find(r => r.name === "Truck fixture")).toMatchObject({
      registrationExpiration: "2027-01-02", tollOnAccount: "Yes", currentValue: "5000.00", retiredOn: "2026-12-20" });

    const restored = await api("office").post(`/api/equipment/${truck}/restore`).expect(200);
    expect(restored.body).toMatchObject({ status: "active", retiredOn: null, salePriceCents: null });
    await reconcileEquipmentRegistrationFlags(a);
    expect(await openFlags()).toHaveLength(1);
  });

  it("shows the same costs on both reports and the overview, and keeps the decision to the office", async () => {
    const [overview, costs] = await Promise.all(["/api/equipment-overview", "/api/equipment-costs"]
      .map(path => api().get(path).expect(200).then(res => res.body)));
    const sum = costs.units.reduce((total: number, row: any) => total + row.totalCents, 0);
    expect(costs.range).toEqual({ key: "12m", from: "2025-12-27", to: "2026-12-26" });
    expect(sum).toBe(40_000);
    expect(overview.totals.spentCents).toBe(sum);
    expect(costs.shopRateCents).toBe(4500);
    const worn = costs.units[0].unit.id;
    expect(costs.units[0]).toMatchObject({ ourShopCents: 40_000, outsideCents: 0, repairCents: 40_000, daysDown: 14 });

    // A retired unit with cost stays on Costs, marked, and leaves the plan.
    await api().post(`/api/equipment/${worn}/retire`).send({ date: "2026-12-26" }).expect(200);
    expect((await api().get("/api/equipment-costs").expect(200)).body.units[0].unit.status).toBe("retired");
    expect((await api().get("/api/equipment-replacement").expect(200)).body.units.map((r: any) => r.unit.id)).not.toContain(worn);
    await api().post(`/api/equipment/${worn}/restore`).expect(200);

    await api().patch(`/api/equipment/${worn}`).send({ replacementDecision: "" }).expect(200);
    const read = async (role: string) => (await api(role).get("/api/equipment-replacement").expect(200)).body.units[0];
    const counts = async (role: string) => (await api(role).get("/api/shop/counts").expect(200)).body;
    const before = await read("shop_manager");
    expect(before).toMatchObject({ unit: { id: worn }, decision: null, suggestion: { verdict: "replace" } });
    expect((await counts("shop_manager")).replacementsDue).toBe(1);

    await api("shop_manager").patch(`/api/equipment/${worn}`).send({ replacementDecision: "keep" }).expect(403);
    await api("office").patch(`/api/equipment/${worn}`).send({ replacementDecision: "keep" }).expect(200);
    const after = await read("shop_manager");
    expect(after).toMatchObject({ decision: "keep", decidedOn: "2026-12-26" });
    expect(after.suggestion).toEqual(before.suggestion);
    expect((await counts("office")).replacementsDue).toBe(0);

    await api("shop_manager").get("/api/equipment-costs").expect(200);
    await api().get("/api/equipment-costs?range=decade").expect(400);
    for (const path of ["/api/equipment-costs", "/api/equipment-replacement"]) {
      await api("field").get(path).expect(403);
      await api().get(path).set("X-Company-Id", b).expect(409);
      await request(app("admin", a, false)).get(path).expect(401);
    }
  });

  it("dates a late-evening finish by the Colorado day and year", async () => {
    const trailer = randomUUID();
    await db.insert(equipment).values({ id: trailer, companyId: b, name: "Late trailer", equipmentType: "trailer" });
    const job = (await api("admin", b).post("/api/shop/jobs")
      .send({ equipmentId: trailer, title: "Axle", canStillBeUsed: true }).expect(201)).body;
    // 10:30 pm on December 31 in Denver is already January in UTC.
    vi.setSystemTime(new Date("2027-01-01T05:30:00Z"));
    await api("admin", b).patch(`/api/shop/jobs/${job.id}`).send({ vendorCostCents: 7_000 }).expect(200);
    await api("admin", b).post(`/api/shop/jobs/${job.id}/finish`).send({ system: "body" }).expect(200);
    const [saved] = await db.select().from(shopJobs).where(eq(shopJobs.id, job.id));
    expect(saved.finishedOn).toBe("2026-12-31");
    const total = async (range: string) => (await api("admin", b).get(`/api/equipment-costs?range=${range}`).expect(200)).body
      .units.reduce((sum: number, row: any) => sum + row.outsideCents, 0);
    expect(await total("year")).toBe(7_000);
    vi.setSystemTime(new Date("2027-01-02T19:00:00Z"));
    expect(await total("year")).toBe(0);
    expect(await total("last_year")).toBe(7_000);
    vi.setSystemTime(new Date("2026-12-26T19:00:00Z"));
  });

  it("counts a copied old ticket's total once", async () => {
    const mower = randomUUID();
    await db.insert(equipment).values({ id: mower, companyId: b, name: "Old mower", equipmentType: "mower" });
    await db.insert(equipmentTickets).values({ companyId: b, equipmentId: mower, reportedById: actor, category: "repair",
      status: "completed", title: "Deck", description: "Bent", laborTime: 3, totalCost: 41_250, completedAt: new Date("2026-09-01T18:00:00Z") });
    await copyLegacyEquipmentTickets([b]);
    await copyLegacyEquipmentTickets([b]);
    const costs = (await api("admin", b).get("/api/equipment-costs?range=all").expect(200)).body;
    expect(costs.units.find((row: any) => row.unit.id === mower)).toMatchObject({ totalCents: 41_250, ourShopCents: 41_250 });
  });

  it("deletes only a record with no history", async () => {
    const refused = await api().delete(`/api/equipment/${truck}`).expect(409);
    expect(refused.body.blockers).toEqual(expect.arrayContaining(["jobs", "snow"]));
    const withFile = await newUnit();
    await db.insert(equipmentFiles).values({ companyId: a, equipmentId: withFile.id, fileName: "a.pdf", fileType: "document",
      storagePath: "/objects/a", uploadedById: actor, documentKind: "manual" });
    expect((await api().delete(`/api/equipment/${withFile.id}`).expect(409)).body.blockers).toEqual(["files"]);
    const mistake = await newUnit();
    await api().delete(`/api/equipment/${mistake.id}`).expect(200);
    expect(await row(mistake.id)).toBeUndefined();
  });
});
