import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { asc, eq, inArray, sql } from "drizzle-orm";
import {
  companies, equipment, equipmentFiles, equipmentReadings, equipmentServiceRecords, equipmentTickets,
  equipmentTicketStatusHistory, shopJobEvents, shopJobs, users, pool as schemaPool,
} from "@workspace/db";
import { db, pool } from "../db";
import { storage } from "../storage";
import { copyLegacyEquipmentTickets } from "../services/legacyEquipmentCopy";
import { registerShopRoutes } from "./shop";

const a = `eq4-${randomUUID()}`, b = `eq4-${randomUUID()}`, actor = `eq4-${randomUUID()}`;
const truck = randomUUID(), mower = randomUUID(), foreign = randomUUID();
const ids = Object.fromEntries(["oldService", "newService", "inspection", "diagnosing", "parts", "completed",
  "closed", "theirs", "crossed"].map(key => [key, randomUUID()])) as Record<string, string>;

// Execute the actual equipment ticket routes, without unrelated CRM startup jobs.
const source = readFileSync(new URL("./routes.ts", import.meta.url), "utf8");
const start = source.indexOf("  // Equipment Tickets - Get all tickets");
const end = source.indexOf("  // ── Snow Events", start);
if (start < 0 || end < 0) throw new Error("Equipment ticket registration not found");
const mount = new Function("app", "storage", "canAccessEquipment", "canEditEquipment",
  transformSync(source.slice(start, end), { loader: "ts", target: "es2022" }).code);

function api(companyId = a, role = "admin", signedIn = true) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    Object.assign(req, {
      isAuthenticated: () => signedIn, user: { id: actor, activeCompanyId: companyId, activeRole: role, accessRole: role },
    });
    next();
  });
  const allowed = (r: string) => ["admin", "shop_manager", "office"].includes(r);
  mount(app, storage, allowed, allowed);
  registerShopRoutes(app);
  return request(app);
}

const at = (iso: string) => new Date(iso);
const base = { companyId: a, equipmentId: truck, reportedById: actor, description: "It is broken" };
const jobs = (companyId = a) => db.select().from(shopJobs).where(eq(shopJobs.companyId, companyId)).orderBy(asc(shopJobs.jobNumber));
const jobOf = async (ticketId: string) => (await db.select().from(shopJobs).where(eq(shopJobs.legacyEquipmentTicketId, ticketId)))[0];
const oldRows = () => db.select().from(equipmentTickets).where(inArray(equipmentTickets.companyId, [a, b]))
  .orderBy(asc(equipmentTickets.id));
const snapshot = async () => ({
  jobs: await jobs(),
  events: await db.select().from(shopJobEvents).where(eq(shopJobEvents.companyId, a)).orderBy(asc(shopJobEvents.id)),
  files: await db.select().from(equipmentFiles).where(eq(equipmentFiles.companyId, a)).orderBy(asc(equipmentFiles.id)),
});

describe("EQ4 cutover on a real database", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    await db.insert(companies).values([{ id: a, name: "Disposable EQ4 A", slug: a }, { id: b, name: "Disposable EQ4 B", slug: b }]);
    await db.insert(users).values({ id: actor, name: "EQ4 fixture", email: `${actor}@example.invalid`, passwordHash: "x" });
    await db.insert(equipment).values([
      { id: truck, companyId: a, name: "Truck fixture", equipmentType: "truck", status: "in_repair", currentMileage: 50_000 },
      { id: mower, companyId: a, name: "Mower fixture", equipmentType: "mower" },
      { id: foreign, companyId: b, name: "Foreign fixture", equipmentType: "truck" },
    ]);
    await db.insert(equipmentTickets).values([
      { ...base, id: ids.oldService, category: "preventative_maintenance", status: "new", title: "Old oil change",
        createdAt: at("2026-03-01T12:00:00Z") },
      // 03:00 UTC is still the evening before in Denver.
      { ...base, id: ids.completed, category: "repair", status: "completed", title: "Alternator",
        workPerformedNotes: "Replaced it", partsUsed: "Alternator", vendorUsed: "Sample Electric", laborTime: 2.5,
        totalCost: 41_250, createdAt: at("2026-03-02T03:00:00Z"), completedAt: at("2026-03-10T05:30:00Z"),
        photos: ["/objects/uploads/one.jpg", "/objects/uploads/two.jpg"] },
      { ...base, id: ids.closed, category: "inspection", status: "closed", title: "DOT inspection", totalCost: 9_000,
        createdAt: at("2026-03-03T12:00:00Z"), closedAt: at("2026-03-04T12:00:00Z") },
      { ...base, id: ids.newService, category: "inspection", status: "diagnosing", title: "Newer inspection",
        createdAt: at("2026-03-04T12:00:00Z") },
      { ...base, id: ids.inspection, equipmentId: mower, category: "inspection", status: "in_repair", title: "Mower check",
        createdAt: at("2026-03-05T12:00:00Z") },
      { ...base, id: ids.diagnosing, category: "safety", status: "diagnosing", title: "Seat belt", laborTime: 1,
        totalCost: 5_000, createdAt: at("2026-03-06T12:00:00Z") },
      { ...base, id: ids.parts, category: "breakdown", status: "waiting_on_parts", title: "Starter",
        createdAt: at("2026-03-07T12:00:00Z") },
      { ...base, id: ids.theirs, companyId: b, equipmentId: foreign, category: "repair", status: "new", title: "Theirs" },
      // A ticket naming another company's unit is left where it is.
      { ...base, id: ids.crossed, equipmentId: foreign, category: "repair", status: "new", title: "Crossed" },
    ]);
    await db.insert(equipmentTicketStatusHistory).values([
      { ticketId: ids.completed, fromStatus: null, toStatus: "new", changedById: actor, notes: "Ticket created",
        createdAt: at("2026-03-02T03:00:00Z") },
      { ticketId: ids.completed, fromStatus: "new", toStatus: "completed", changedById: actor,
        createdAt: at("2026-03-10T05:30:00Z") },
    ]);
  });
  afterAll(async () => {
    await db.delete(companies).where(inArray(companies.id, [a, b]));
    await db.delete(users).where(eq(users.id, actor));
    await Promise.all([pool.end(), schemaPool.end()]);
  });

  it("copies every ticket once, leaving the old rows and the unit alone", async () => {
    const before = await oldRows();
    const [unitBefore] = await db.select().from(equipment).where(eq(equipment.id, truck));
    const result = await copyLegacyEquipmentTickets([a, b]);
    expect(result).toEqual({ copied: 8, byStatus: { next: 2, done: 2, in_shop: 3, waiting_parts: 1 }, failedCompanies: 0 });

    const copied = await jobs();
    // Job numbers follow creation order.
    expect(copied.map(job => job.legacyEquipmentTicketId)).toEqual(
      [ids.oldService, ids.completed, ids.closed, ids.newService, ids.inspection, ids.diagnosing, ids.parts]);
    expect(copied.map(job => job.jobNumber)).toEqual([1001, 1002, 1003, 1004, 1005, 1006, 1007]);
    // Only the newest open service ticket on a unit stays a service.
    expect(copied.map(job => [job.kind, job.status, job.system])).toEqual([
      ["repair", "next", "other"], ["repair", "done", "other"], ["service", "done", null], ["service", "in_shop", null],
      ["service", "in_shop", null], ["repair", "in_shop", "other"], ["repair", "waiting_parts", "other"],
    ]);
    expect(await jobOf(ids.completed)).toMatchObject({
      title: "Alternator", openedOn: "2026-03-01", finishedOn: "2026-03-09", downFrom: null, hours: 2.5,
      laborRateCents: 0, otherCostCents: 41_250, vendorName: "Sample Electric",
      note: "Description:\nIt is broken\n\nWork performed:\nReplaced it\n\nParts used:\nAlternator",
    });
    expect(await jobOf(ids.closed)).toMatchObject({ finishedOn: "2026-03-04" });
    expect(await jobOf(ids.parts)).toMatchObject({ laborRateCents: null, otherCostCents: null, finishedOn: null });
    expect(await jobOf(ids.crossed)).toBeUndefined();
    expect(await jobs(b)).toMatchObject([{ jobNumber: 1001, legacyEquipmentTicketId: ids.theirs }]);

    const { events, files } = await snapshot();
    expect(events.map(e => [e.fromStatus, e.toStatus, e.note]).sort()).toEqual(
      [[null, "next", "Ticket created"], ["next", "done", null]].sort());
    expect(files.map(f => [f.fileName, f.documentKind, f.jobId])).toEqual(expect.arrayContaining([
      ["one.jpg", "photo", (await jobOf(ids.completed)).id], ["two.jpg", "photo", (await jobOf(ids.completed)).id],
    ]));
    expect(files).toHaveLength(2);

    expect(await oldRows()).toEqual(before);
    expect((await db.select().from(equipment).where(eq(equipment.id, truck)))[0]).toEqual(unitBefore);
    expect(await db.select().from(equipmentReadings).where(eq(equipmentReadings.companyId, a))).toHaveLength(0);
    expect(await db.select().from(equipmentServiceRecords).where(eq(equipmentServiceRecords.companyId, a))).toHaveLength(0);
  });

  it("changes nothing when run again", async () => {
    const before = await snapshot();
    expect(await copyLegacyEquipmentTickets([a, b])).toEqual({ copied: 0, byStatus: {}, failedCompanies: 0 });
    expect(await snapshot()).toEqual(before);
  });

  it("shows the copies in history and on the unit with the old totals", async () => {
    const history = (await api().get(`/api/shop/history?equipmentId=${truck}`).expect(200)).body;
    expect(history.jobs.map((job: { title: string; totalCents: number }) => [job.title, job.totalCents]))
      .toEqual([["Alternator", 41_250], ["DOT inspection", 9_000]]);
    const board = (await api().get("/api/shop/board").expect(200)).body;
    // An open ticket's old total is not costed a second time through its hours.
    expect(board.inShop.find((job: { title: string }) => job.title === "Seat belt").totalCents).toBe(5_000);
    const units = await storage.getEquipmentWithTicketCounts(a);
    expect(Object.fromEntries(units.map(unit => [unit.name, unit.openJobCount])))
      .toEqual({ "Truck fixture": 4, "Mower fixture": 1 });
  });

  it("keeps the old total when the shop finishes a copied job", async () => {
    const job = await jobOf(ids.diagnosing);
    await api().post(`/api/shop/jobs/${job.id}/finish`).send({ reading: 50_100, system: "body" }).expect(200);
    const saved = (await api().get(`/api/shop/jobs/${job.id}`).expect(200)).body;
    expect(saved).toMatchObject({ status: "done", laborRateCents: 0, totalCents: 5_000 });
  });

  it("closes the old writes, checks the company on history and finds the job for an old link", async () => {
    const before = await oldRows();
    for (const [method, url] of [["post", "/api/equipment-tickets"], ["patch", `/api/equipment-tickets/${ids.parts}`],
      ["delete", `/api/equipment-tickets/${ids.parts}`]] as const) {
      const refused = await api()[method](url).send({ equipmentId: truck, title: "x", status: "closed" }).expect(409);
      expect(refused.body.message).toContain("Shop board");
      await api(a, "admin", false)[method](url).expect(401);
    }
    expect(await oldRows()).toEqual(before);

    expect((await api().get(`/api/equipment-tickets/${ids.completed}/history`).expect(200)).body).toHaveLength(2);
    await api(b).get(`/api/equipment-tickets/${ids.completed}/history`).expect(404);
    await api(a, "field").get(`/api/equipment-tickets/${ids.completed}/history`).expect(403);
    await api().get(`/api/equipment-tickets/${ids.completed}`).expect(200);

    expect((await api(a, "office").get(`/api/shop/legacy-tickets/${ids.completed}`).expect(200)).body)
      .toEqual({ jobId: (await jobOf(ids.completed)).id });
    await api(b).get(`/api/shop/legacy-tickets/${ids.completed}`).expect(404);
    await api(a, "field").get(`/api/shop/legacy-tickets/${ids.completed}`).expect(403);
  });
});
