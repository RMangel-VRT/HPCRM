import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  companies, equipment, equipmentFiles, equipmentReadings, equipmentServiceRecords, insertEquipmentFileSchema,
  shopJobItems, shopJobs, users, pool as schemaPool,
} from "@workspace/db";
import { db, pool } from "../db";
import { registerShopRoutes } from "./shop";
import { addJobFile, assertJobFile } from "../services/shopJobs";
import { snowTeamWarnings } from "../../../../lib/db/src/snowRosterContracts";

const a = `eq2-${randomUUID()}`, b = `eq2-${randomUUID()}`, actor = `eq2-${randomUUID()}`;
const truck = randomUUID(), mower = randomUUID(), trailer = randomUUID(), plow = randomUUID(), atv = randomUUID();
const retired = randomUUID(), foreign = randomUUID();

function app(role = "admin", companyId = a) {
  const instance = express();
  instance.use(express.json());
  instance.use((req, _res, next) => {
    Object.assign(req, { isAuthenticated: () => true, user: { id: actor, activeCompanyId: companyId, activeRole: role } });
    next();
  });
  registerShopRoutes(instance);
  return instance;
}
const api = (role?: string, company?: string) => request(app(role, company));
const unitRow = async (id: string) => (await db.select().from(equipment).where(eq(equipment.id, id)))[0];
const jobRow = async (id: string) => (await db.select().from(shopJobs).where(eq(shopJobs.id, id)))[0];
const readingsOf = (id: string) => db.select().from(equipmentReadings).where(eq(equipmentReadings.equipmentId, id));
const recordsOf = (id: string) => db.select().from(equipmentServiceRecords).where(eq(equipmentServiceRecords.equipmentId, id));
const problem = async (equipmentId: string, canStillBeUsed: boolean, title = "Fixture problem") =>
  (await api().post("/api/shop/jobs").send({ equipmentId, title, canStillBeUsed }).expect(201)).body;
const ownUnit = async (name: string) => {
  const id = randomUUID();
  await db.insert(equipment).values({ id, companyId: a, name, equipmentType: "trailer" });
  return id;
};
const plans = async () => (await api().get("/api/shop/plans")).body as
  { id: string; equipmentType: string; defaultKey: string; name: string }[];
const taskOf = async (type: string, key: string) =>
  (await plans()).find(t => t.equipmentType === type && t.defaultKey === key)!;
const mark = async (job: { id: string; items: { id: string; kind: string; label: string }[] }, needsWork: string[] = []) => {
  for (const item of job.items) {
    await api("shop_manager").patch(`/api/shop/jobs/${job.id}/items/${item.id}`)
      .send({ result: item.kind === "service" ? "done" : needsWork.includes(item.label) ? "needs_work" : "good" }).expect(200);
  }
};

describe("EQ2 real database", { timeout: 30_000 }, () => {
  beforeAll(async () => {
    for (const file of ["0135_equipment_foundation.sql", "0136_shop_jobs.sql"]) {
      await db.execute(sql.raw(readFileSync(new URL(`../../../../.migration-backup/migrations/${file}`, import.meta.url), "utf8")));
    }
    await db.insert(companies).values([{ id: a, name: "Disposable EQ2 A", slug: a }, { id: b, name: "Disposable EQ2 B", slug: b }]);
    await db.insert(users).values({ id: actor, name: "EQ2 fixture", email: `${actor}@example.invalid`, passwordHash: "x" });
    await db.insert(equipment).values([
      { id: truck, companyId: a, name: "Truck fixture", equipmentType: "truck", snowRole: "plow_truck", year: 2020, make: "Ford" },
      { id: mower, companyId: a, name: "Mower fixture", equipmentType: "mower" },
      { id: trailer, companyId: a, name: "Trailer fixture", equipmentType: "trailer" },
      { id: plow, companyId: a, name: "Plow fixture", equipmentType: "specialty" },
      { id: atv, companyId: a, name: "ATV fixture", equipmentType: "atv_utv" },
      { id: retired, companyId: a, name: "Retired fixture", equipmentType: "truck", status: "retired" },
      { id: foreign, companyId: b, name: "Foreign fixture", equipmentType: "truck" },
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

  it("logs problems, numbers jobs per company and parks an unusable unit", async () => {
    const first = await problem(plow, true, "Loose mount");
    expect(first).toMatchObject({ jobNumber: 1001, kind: "repair", status: "next", downFrom: null, openedOn: "2026-12-26",
      events: [{ fromStatus: null, toStatus: "next", byName: "EQ2 fixture" }] });
    expect((await unitRow(plow)).status).toBe("active");
    const second = await problem(plow, false, "Cylinder leaks");
    expect(second).toMatchObject({ jobNumber: 1002, downFrom: "2026-12-26", unit: { status: "out_of_service" } });
    const theirs = await api(undefined, b).post("/api/shop/jobs")
      .send({ equipmentId: foreign, title: "Theirs", canStillBeUsed: true }).expect(201);
    expect(theirs.body.jobNumber).toBe(1001);
    await api().post("/api/shop/jobs").send({ equipmentId: foreign, title: "x", canStillBeUsed: true }).expect(404);
    await api().post("/api/shop/jobs").send({ equipmentId: retired, title: "x", canStillBeUsed: true }).expect(422);
    await api().get(`/api/shop/jobs/${theirs.body.id}`).expect(404);
    for (const [method, url, body] of [["patch", "", { title: "x" }], ["post", "/status", { status: "in_shop" }],
      ["post", "/cancel", { reason: "x" }]] as const) {
      await api()[method](`/api/shop/jobs/${theirs.body.id}${url}`).send(body).expect(404);
    }
  });

  it("limits office to reads, logging a problem and the outside invoice", async () => {
    const job = (await api("office").post("/api/shop/jobs")
      .send({ equipmentId: atv, title: "Flat tire", canStillBeUsed: true, reportedByName: "North crew" }).expect(201)).body;
    for (const url of ["/board", "/counts", "/parts", "/history", `/jobs/${job.id}`]) await api("office").get(`/api/shop${url}`).expect(200);
    const saved = await api("office").patch(`/api/shop/jobs/${job.id}`).send({ vendorName: "Sample Tire", vendorCostCents: 8000 }).expect(200);
    expect(saved.body).toMatchObject({ vendorName: "Sample Tire", totalCents: 8000, reportedByName: "North crew" });
    for (const body of [{ title: "x" }, { hours: 1 }, { vendorName: "x", note: "y" }, { status: "done" }]) {
      await api("office").patch(`/api/shop/jobs/${job.id}`).send(body).expect(403);
    }
    const writes = [["post", "/jobs/service"], ["post", `/jobs/${job.id}/status`], ["patch", `/jobs/${job.id}/items/x`],
      ["post", `/jobs/${job.id}/finish`], ["post", `/jobs/${job.id}/cancel`], ["post", `/jobs/${job.id}/parts`],
      ["patch", `/jobs/${job.id}/parts/x`], ["delete", `/jobs/${job.id}/parts/x`]] as const;
    for (const [method, url] of writes) await api("office")[method](`/api/shop${url}`).send({}).expect(403);
    await api("field").get("/api/shop/board").expect(403);
    await api().get("/api/shop/board").set("X-Company-Id", b).expect(409);
    await api().patch(`/api/shop/jobs/${job.id}`).send({ bogus: 1 }).expect(400);
    await api("shop_manager").post(`/api/shop/jobs/${job.id}/cancel`).send({ reason: "  " }).expect(400);
    await api("shop_manager").post(`/api/shop/jobs/${job.id}/cancel`).send({ reason: "Duplicate" }).expect(200);
  });

  it("starts a service from the due bundle, once, with the look-over list", async () => {
    await api().post("/api/shop/jobs/service").send({ equipmentId: truck }).expect(422);
    const oil = await taskOf("truck", "oil"), rotate = await taskOf("truck", "rotate"), mowerOil = await taskOf("mower", "oil");
    await api().post(`/api/shop/equipment/${truck}/baselines`).send({ baselines: [
      { taskId: oil.id, doneOn: "2026-06-01" }, { taskId: rotate.id, doneOn: "2026-01-10" },
    ] }).expect(201);
    const due = (await api().get("/api/shop/board")).body.due;
    expect(due).toMatchObject([{ id: truck, description: "2020 Ford", snowRole: "plow_truck", nextService: { state: "overdue" } }]);
    await api().post("/api/shop/jobs/service").send({ equipmentId: truck, taskIds: [mowerOil.id] }).expect(422);
    const [one, two] = await Promise.all([
      api("shop_manager").post("/api/shop/jobs/service").send({ equipmentId: truck }),
      api("shop_manager").post("/api/shop/jobs/service").send({ equipmentId: truck }),
    ]);
    expect([one.status, two.status].sort()).toEqual([201, 409]);
    const job = (one.status === 201 ? one : two).body;
    expect((one.status === 409 ? one : two).body).toMatchObject({ jobId: job.id, code: "SERVICE_JOB_OPEN" });
    expect(job).toMatchObject({ status: "in_shop", startedOn: "2026-12-26", downFrom: null, unit: { status: "in_repair" } });
    expect(job.items.filter((i: any) => i.kind === "service").map((i: any) => i.taskId).sort()).toEqual([oil.id, rotate.id].sort());
    expect(job.items.filter((i: any) => i.kind === "check").map((i: any) => i.label))
      .toEqual(["Tires", "Brakes", "Lights and signals", "Fluid leaks", "Belts and hoses", "Hitch"]);
    expect((await api().get("/api/shop/board")).body.due).toEqual([]);
    await api().patch(`/api/shop/jobs/${job.id}/items/${job.items[0].id}`).send({ result: "good" }).expect(422);
  });

  it("changes nothing when a finish is incomplete, and names what is missing", async () => {
    const service = (await db.select().from(shopJobs).where(and(eq(shopJobs.equipmentId, truck), eq(shopJobs.kind, "service"))))[0];
    const before = await jobRow(service.id);
    const items = (await api().get(`/api/shop/jobs/${service.id}`)).body.items;
    const noReading = await api().post(`/api/shop/jobs/${service.id}/finish`).send({}).expect(422);
    expect(noReading.body.code).toBe("FINISH_INCOMPLETE");
    expect(noReading.body.missing).toMatchObject({ reading: true, system: false });
    expect(noReading.body.missing.items).toHaveLength(items.length);
    expect(noReading.body.message).toContain("odometer reading");
    expect(noReading.body.message).toContain("Fluid leaks");
    for (const item of items.slice(1)) {
      await api().patch(`/api/shop/jobs/${service.id}/items/${item.id}`).send({ result: item.kind === "service" ? "done" : "good" }).expect(200);
    }
    const unmarked = await api().post(`/api/shop/jobs/${service.id}/finish`).send({ reading: 50_000 }).expect(422);
    expect(unmarked.body.missing).toMatchObject({ reading: false, items: [{ id: items[0].id, label: items[0].label }] });

    const repair = await problem(truck, true, "Rattle");
    const noSystem = await api().post(`/api/shop/jobs/${repair.id}/finish`).send({ reading: 50_000 }).expect(422);
    expect(noSystem.body).toMatchObject({ missing: { system: true } });
    expect(noSystem.body.message).toContain("system");
    expect(await readingsOf(truck)).toHaveLength(0);
    expect((await recordsOf(truck)).filter(r => r.source === "job")).toHaveLength(0);
    expect(await jobRow(service.id)).toMatchObject({ status: before.status, finishedOn: null, laborRateCents: null });
    await api().post(`/api/shop/jobs/${repair.id}/cancel`).send({ reason: "Fixture" }).expect(200);
  });

  it("finishes once for two people, writing records, snapshot and one repair per item", async () => {
    const service = (await db.select().from(shopJobs).where(and(eq(shopJobs.equipmentId, truck), eq(shopJobs.kind, "service"))))[0];
    const items = (await api().get(`/api/shop/jobs/${service.id}`)).body.items;
    await mark({ id: service.id, items }, ["Tires", "Fluid leaks"]);
    await api().patch(`/api/shop/jobs/${service.id}`).send({ hours: 2 }).expect(200);
    await api().post(`/api/shop/jobs/${service.id}/parts`).send({ name: "Filter", quantity: 2, unitCostCents: 1250 }).expect(201);
    const finish = () => api("shop_manager").post(`/api/shop/jobs/${service.id}/finish`).send({ reading: 50_000 });
    const [one, two] = await Promise.all([finish(), finish()]);
    expect([one.status, two.status].sort()).toEqual([200, 409]);
    const body = (one.status === 200 ? one : two).body;
    expect(body.job).toMatchObject({ status: "done", finishedOn: "2026-12-26", finishedById: actor, laborRateCents: 4500,
      totalCents: 2500 + 9000, daysDown: null, unit: { status: "active" } });
    expect(body.nextService.dueDate > "2027-01-01").toBe(true);
    expect(body.followUps.map((f: any) => [f.title, f.system, f.status, f.foundInJobId])).toEqual([
      ["Tires needs work", "tires", "next", service.id], ["Fluid leaks needs work", "engine", "next", service.id]]);
    expect(await db.select().from(shopJobs).where(eq(shopJobs.foundInJobId, service.id))).toHaveLength(2);
    expect(await readingsOf(truck)).toMatchObject([{ source: "job", jobId: service.id, value: 50_000 }]);
    const written = (await recordsOf(truck)).filter(r => r.source === "job");
    expect(written).toHaveLength(2);
    expect(written).toMatchObject([{ jobId: service.id, meterValue: 50_000, doneOn: "2026-12-26" }, { jobId: service.id }]);

    // Late outside invoices stay editable; results and the reading do not.
    await api().patch("/api/shop/settings").send({ shopRateCents: 6000 }).expect(200);
    const late = await api("office").patch(`/api/shop/jobs/${service.id}`).send({ vendorName: "Outside", vendorCostCents: 1000 }).expect(200);
    expect(late.body.totalCents).toBe(2500 + 9000 + 1000);
    await api().patch(`/api/shop/jobs/${service.id}`).send({ hours: 1 }).expect(200);
    const partId = late.body.parts[0].id;
    await api().patch(`/api/shop/jobs/${service.id}/parts/${partId}`).send({ quantity: 1 }).expect(200);
    expect((await api().get(`/api/shop/jobs/${service.id}`)).body.totalCents).toBe(1250 + 4500 + 1000);
    await api().delete(`/api/shop/jobs/${service.id}/parts/${partId}`).expect(200);
    await api().patch(`/api/shop/jobs/${service.id}`).send({ title: "x" }).expect(409);
    await api().patch(`/api/shop/jobs/${service.id}/items/${items[0].id}`).send({ result: null }).expect(409);
    await api().post(`/api/shop/jobs/${service.id}/status`).send({ status: "next" }).expect(409);
    await api().post(`/api/shop/jobs/${service.id}/cancel`).send({ reason: "x" }).expect(409);
  });

  it("leaves a parked unit parked and follows status changes in Snow warnings", async () => {
    const warnings = async () => snowTeamWarnings({ methods: ["plow"] },
      [{ ...(await unitRow(truck)), ownership: "owned" }], "2027-04-01", null, "2026-12-26").map(w => w.code);
    const parked = await problem(truck, false, "Transmission slips");
    expect(await warnings()).toEqual(["equipment_out_of_service"]);
    const other = await problem(truck, true, "Wiper arm");
    const moved = await api().post(`/api/shop/jobs/${other.id}/status`).send({ status: "in_shop" }).expect(200);
    expect(moved.body).toMatchObject({ startedOn: "2026-12-26", downFrom: "2026-12-26", unit: { status: "out_of_service" } });
    const done = await api().post(`/api/shop/jobs/${other.id}/finish`).send({ reading: 50_100, system: "body" }).expect(200);
    expect(done.body.job).toMatchObject({ daysDown: 1, unit: { status: "out_of_service" } });

    // The parked job itself moves through the shop and releases the unit.
    vi.setSystemTime(new Date("2026-12-28T19:00:00Z"));
    await api().post(`/api/shop/jobs/${parked.id}/status`).send({ status: "waiting_parts" }).expect(200);
    expect((await jobRow(parked.id)).startedOn).toBeNull();
    const finished = await api().post(`/api/shop/jobs/${parked.id}/finish`).send({ reading: 50_100, system: "transmission" }).expect(200);
    expect(finished.body.job).toMatchObject({ daysDown: 2, unit: { status: "active" } });
    expect(await warnings()).toEqual([]);

    // Another job in the shop keeps the unit in repair.
    const [first, second] = [await problem(truck, true), await problem(truck, true)];
    for (const job of [first, second]) await api().post(`/api/shop/jobs/${job.id}/status`).send({ status: "in_shop" }).expect(200);
    expect(await warnings()).toEqual(["equipment_in_repair"]);
    await db.update(shopJobs).set({ downFrom: null }).where(eq(shopJobs.id, second.id));
    await api().post(`/api/shop/jobs/${first.id}/cancel`).send({ reason: "Fixture" }).expect(200);
    expect((await unitRow(truck)).status).toBe("in_repair");
    await api().post(`/api/shop/jobs/${second.id}/cancel`).send({ reason: "Fixture" }).expect(200);
    expect((await unitRow(truck)).status).toBe("active");
  });

  it("needs no reading without a meter and never revives a retired unit", async () => {
    const job = await problem(trailer, false, "Broken coupler");
    await db.update(equipment).set({ status: "retired" }).where(eq(equipment.id, trailer));
    await api().post(`/api/shop/jobs/${job.id}/finish`).send({ reading: 5, system: "body" }).expect(422);
    await api().post(`/api/shop/jobs/${job.id}/finish`).send({ system: "body" }).expect(200);
    expect((await unitRow(trailer)).status).toBe("retired");
  });

  it("cancels without records or cost", async () => {
    const task = await taskOf("mower", "blades");
    const job = (await api().post("/api/shop/jobs/service").send({ equipmentId: mower, taskIds: [task.id] }).expect(201)).body;
    await api().patch(`/api/shop/jobs/${job.id}`).send({ hours: 3 }).expect(200);
    const canceled = await api("shop_manager").post(`/api/shop/jobs/${job.id}/cancel`).send({ reason: "Wrong unit" }).expect(200);
    expect(canceled.body).toMatchObject({ status: "canceled", totalCents: 0, unit: { status: "active" } });
    expect(canceled.body.events.at(-1)).toMatchObject({ toStatus: "canceled", note: "Wrong unit" });
    expect(await recordsOf(mower)).toHaveLength(0);
    await api().patch(`/api/shop/jobs/${job.id}`).send({ vendorName: "x" }).expect(409);
    await api().post(`/api/shop/jobs/${job.id}/parts`).send({ name: "x" }).expect(409);
    // A new service may start once the old one is closed.
    await api().post("/api/shop/jobs/service").send({ equipmentId: mower, taskIds: [task.id] }).expect(201);
  });

  it("reads the board, parts, counts and paged history", async () => {
    const open = (await api().get("/api/shop/board")).body;
    const waiting = open.next.find((j: any) => j.title === "Loose mount");
    await api().post(`/api/shop/jobs/${waiting.id}/status`).send({ status: "waiting_parts" }).expect(200);
    const withPart = await api().post(`/api/shop/jobs/${waiting.id}/parts`).send({ name: "Pin", state: "need" }).expect(201);
    const counts = async () => (await api("office").get("/api/shop/counts").expect(200)).body;
    const board = (await api().get("/api/shop/board")).body;
    const openCount = board.next.length + board.inShop.length + board.waitingParts.length;
    expect(await counts()).toEqual({
      jobs: openCount + board.due.length, partsNotHere: 1, meterCheckDue: true, meterUnits: expect.any(Number), renewalsDue: 0,
      replacementsDue: 0,
    });
    expect(board.waitingParts).toMatchObject([{ partsHere: false, unit: { name: "Plow fixture", snowRole: null } }]);
    expect((await api().get("/api/shop/parts")).body).toMatchObject([{ name: "Pin", quantity: 1, unitName: "Plow fixture" }]);
    await api().patch(`/api/shop/jobs/${waiting.id}/parts/${withPart.body.parts[0].id}`).send({ state: "here" }).expect(200);
    expect((await counts()).partsNotHere).toBe(0);
    expect((await api().get("/api/shop/board")).body.waitingParts[0].partsHere).toBe(true);

    await api().post("/api/shop/meter-check").send({ readings: [{ equipmentId: truck, value: 50_200 }] }).expect(201);
    expect((await counts()).meterCheckDue).toBe(false);
    // Checked Dec 28, so next due Jan 11 and flagged from Jan 9.
    vi.setSystemTime(new Date("2027-01-08T19:00:00Z"));
    expect((await counts()).meterCheckDue).toBe(false);
    vi.setSystemTime(new Date("2027-01-09T19:00:00Z"));
    expect((await counts()).meterCheckDue).toBe(true);

    const all = (await api().get("/api/shop/history?from=&kind=")).body;
    expect(all.total).toBe(all.jobs.length);
    expect(all.jobs.every((j: any) => j.status === "done")).toBe(true);
    expect(board.finished).toHaveLength(all.total);
    const dates = all.jobs.map((j: any) => j.finishedOn);
    expect(dates).toEqual([...dates].sort().reverse());
    const page = (await api().get("/api/shop/history?pageSize=2&page=2")).body;
    expect(page).toMatchObject({ total: all.total, page: 2 });
    expect(page.jobs.map((j: any) => j.id)).toEqual(all.jobs.slice(2, 4).map((j: any) => j.id));
    expect((await api().get(`/api/shop/history?equipmentId=${trailer}`)).body.total).toBe(1);
    expect((await api().get("/api/shop/history?kind=service")).body.total).toBe(1);
    expect((await api().get("/api/shop/history?from=2026-12-28&to=2026-12-28")).body.total).toBe(2);
    expect((await api(undefined, b).get("/api/shop/history")).body.total).toBe(0);
  });

  it("attaches a job's files only to that unit and company, with office limited to invoices", async () => {
    const unit = await ownUnit("Files fixture");
    const job = await problem(unit, true, "Cracked plow mount");
    const target = { companyId: a, equipmentId: unit, jobId: job.id, documentKind: "photo" as const };
    await assertJobFile("shop_manager", target);
    await expect(assertJobFile("shop_manager", { ...target, equipmentId: truck })).rejects.toMatchObject({ status: 404 });
    await expect(assertJobFile("shop_manager", { ...target, companyId: b })).rejects.toMatchObject({ status: 404 });
    await expect(assertJobFile("office", target)).rejects.toMatchObject({ status: 403 });
    await assertJobFile("office", { ...target, documentKind: "invoice" });
    const file = await addJobFile("office", {
      ...target, documentKind: "invoice", fileName: "bill.pdf", fileType: "document",
      storagePath: "/objects/uploads/fixture", uploadedById: actor,
    });
    expect((await api().get(`/api/shop/jobs/${job.id}`)).body).toMatchObject({
      reading: null, files: [{ id: file.id, documentKind: "invoice" }],
    });
    await api().post(`/api/shop/jobs/${job.id}/cancel`).send({ reason: "Fixture" }).expect(200);
    await expect(assertJobFile("admin", target)).rejects.toMatchObject({ status: 409 });
  });

  it("searches finished work by title, unit name and job number within the company", async () => {
    const unit = await ownUnit("Winch carrier");
    const job = await problem(unit, true, "Searchable 100% winch");
    await api().post(`/api/shop/jobs/${job.id}/finish`).send({ system: "body" }).expect(200);
    const found = async (q: string, company?: string) =>
      (await api("office", company).get("/api/shop/history").query({ q }).expect(200)).body.jobs.map((j: any) => j.id);
    expect(await found("100% winch")).toEqual([job.id]);
    expect(await found("100_ winch")).toEqual([]);
    expect(await found("winch carr")).toContain(job.id);
    expect(await found(String(job.jobNumber))).toContain(job.id);
    expect(await found("winch", b)).toEqual([]);
  });

  it("protects unit history, keeps the file route closed and still removes a whole company", async () => {
    await expect(db.delete(equipment).where(eq(equipment.id, truck))).rejects.toMatchObject({
      cause: { constraint: "shop_jobs_equipment_id_fkey" },
    });
    const parsed = insertEquipmentFileSchema.partial().parse({ fileName: "x", jobId: "j", documentKind: "invoice" });
    expect(parsed).not.toHaveProperty("jobId");
    expect(parsed).not.toHaveProperty("documentKind");
    const [job] = await db.select().from(shopJobs).where(and(eq(shopJobs.equipmentId, truck), eq(shopJobs.status, "done")));
    await db.insert(equipmentFiles).values({ companyId: a, equipmentId: truck, jobId: job.id, documentKind: "invoice",
      fileName: "invoice.pdf", fileType: "pdf", storagePath: "/objects/fixture", uploadedById: actor });
    expect((await api().get(`/api/shop/jobs/${job.id}`)).body.files).toMatchObject([{ fileName: "invoice.pdf" }]);
    await db.delete(companies).where(eq(companies.id, a));
    expect(await db.select().from(shopJobs).where(eq(shopJobs.companyId, a))).toHaveLength(0);
    expect(await db.select().from(shopJobItems).where(eq(shopJobItems.companyId, a))).toHaveLength(0);
  });

});
