// @vitest-environment node
import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { agreements, agreementTerms, companies, companyUsers, customers, seasons, settings, snowBillingLines,
  snowEventLog, snowEventPropertyImpacts, snowEvents, snowPeople, snowRunStops, snowStopWork, snowTeams, termRates,
  termScopeLines, users, pool as schemaPool } from "@workspace/db";
import { db, pool } from "../db";
import { registerSnowRoutes } from "./snow";
import { runStormBillingBuild } from "../services/snowBilling";

vi.mock("../services/invoiceFeature", () => ({ isInvoiceCenterEnabled: vi.fn(async () => true) }));
vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });

const company = randomUUID(), other = randomUUID(), season = randomUUID(), actor = randomUUID(), leader = randomUUID();
const walks = randomUUID(), planned = randomUUID();
const aspen = randomUUID(), birch = randomUUID(), flat = randomUUID(), none = randomUUID();

function app(role = "admin", companyId = company) {
  const instance = express();
  instance.use(express.json(), (req, _res, next) => {
    Object.assign(req, { isAuthenticated: () => true,
      user: { id: actor, activeCompanyId: companyId, activeRole: role, activeTags: [] } });
    next();
  });
  registerSnowRoutes(instance);
  return instance;
}
async function storm(entryMode: "log" | "run_sheets" = "log") {
  const [event] = await db.insert(snowEvents).values({ companyId: company, seasonId: season, createdByUserId: actor,
    eventName: "Synthetic SB6", snowRange: '2-4"', eventStartDateTime: new Date("2026-12-02T11:30:00Z"), entryMode }).returning();
  return event.id;
}
const add = (eventId: string, body: object) => request(app()).post(`/api/snow-events/${eventId}/run-stops`).send(body);
const ourCrew = (eventId: string, customerId: string, extra: object) => add(eventId, { customerId, teamId: null, ...extra });
const action = (id: string, body: object, role = "admin") => request(app(role)).patch(`/api/snow/run-stops/${id}`).send(body);
const stopRow = async (id: string) => (await db.select().from(snowRunStops).where(eq(snowRunStops.id, id)))[0];
const workRows = (stopId: string) => db.select().from(snowStopWork).where(eq(snowStopWork.stopId, stopId));
const review = async (eventId: string) => (await request(app()).get(`/api/snow-events/${eventId}/billing`)).body;
const group = async (eventId: string, customerId: string) =>
  (await review(eventId)).customers.find((c: { customerId: string }) => c.customerId === customerId);
async function lockAndBuild(eventId: string) {
  expect((await request(app()).post(`/api/snow-events/${eventId}/lock`)).status).toBe(200);
  await runStormBillingBuild(company, eventId, actor);
}
const invoice = (eventId: string) => request(app()).post(`/api/snow-events/${eventId}/invoices`);
const drop = (eventId: string, stopId: string, method: string, companyId = company) =>
  request(app("admin", companyId)).delete(`/api/snow-events/${eventId}/billing/stops/${stopId}/services/${method}`);
const lines = async (eventId: string, customerId: string) =>
  (await db.select().from(snowBillingLines).where(and(eq(snowBillingLines.snowEventId, eventId), eq(snowBillingLines.customerId, customerId))))
    .map(l => ({ rateKey: l.rateKey, quantity: Number(l.quantity), unit: l.unit, rateCents: l.rateCents }))
    .sort((a, b) => String(a.rateKey).localeCompare(String(b.rateKey)));

describe("SB6 several services per property", () => {
  beforeAll(async () => {
    await db.insert(companies).values([{ id: company, name: "Synthetic SB6", slug: company }, { id: other, name: "Other SB6", slug: other }]);
    await db.insert(users).values({ id: actor, name: "SB6 Admin", passwordHash: "not-a-login" });
    await db.insert(companyUsers).values({ companyId: company, userId: actor, role: "admin" });
    await db.insert(settings).values({ companyId: company, companyName: "Synthetic SB6", featureFlags: JSON.stringify({ invoiceCenter: true }) });
    await db.insert(seasons).values({ id: season, companyId: company, name: "2026-27", startDate: "2026-10-01", endDate: "2027-05-31" });
    await db.insert(customers).values(([[aspen, "Aspen"], [birch, "Birch"], [flat, "Flat"], [none, "Nocontract"]] as const)
      .map(([id, name]) => ({ id, companyId: company, name, street: "1 Synthetic", city: "Test", state: "CO", zip: "80000" })));
    for (const [customerId, pricing, extra] of [[aspen, "time_and_materials", 0], [birch, "time_and_materials", 1000], [flat, "flat_rate", 0]] as const) {
      const [agreement] = await db.insert(agreements).values({ companyId: company, customerId }).returning();
      const [term] = await db.insert(agreementTerms).values({ companyId: company, agreementId: agreement.id, seasonLabel: "2026-27 Snow",
        line: "snow", billingType: pricing === "flat_rate" ? "equal_monthly" : pricing, snowPricing: pricing, status: "active", startDate: "2026-10-01", endDate: "2027-05-31" }).returning();
      await db.insert(termScopeLines).values({ companyId: company, termId: term.id, serviceKey: "snow_walks", line: "snow" });
      await db.insert(termRates).values(([
        ["rate_hand_shovel", "HR", 7500], ["rate_atv", "HR", 9000], ["rate_plow_truck", "HR", 15000],
        ["rate_ice_melt", "lb", 125], ["rate_ice_melt_application", "HR", 8500],
      ] as const).map(([rateKey, unit, cents], sortOrder) => ({ companyId: company, termId: term.id, rateKey, unit,
        line: "snow" as const, category: "Snow", label: rateKey, priceCents: cents + extra, sortOrder })));
    }
    await db.insert(snowPeople).values({ id: leader, companyId: company, name: "Lead" });
    await db.insert(snowTeams).values({ id: walks, companyId: company, seasonId: season, name: "Walks", kind: "crew",
      leaderPersonId: leader, methods: ["hand", "snowblower"] });
  });
  afterAll(async () => {
    await db.delete(companies).where(inArray(companies.id, [company, other]));
    await db.delete(users).where(eq(users.id, actor));
    await Promise.all([pool.end(), schemaPool.end()]);
  });

  it("turns each ticked service into its own line", async () => {
    const id = await storm();
    const res = await ourCrew(id, aspen, { iceMeltLbs: 400,
      services: [{ method: "hand", people: 8, hours: 3.5 }, { method: "ice_melt", hours: 4 }] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const [stop, ...rest] = await db.select().from(snowRunStops).where(eq(snowRunStops.snowEventId, id));
    expect(rest).toHaveLength(0);
    expect(stop).toMatchObject({ status: "done", enteredByOffice: true, methods: ["hand", "ice_melt"] });
    expect(Number(stop.iceMeltLbs)).toBe(400);
    expect(await workRows(stop.id)).toHaveLength(2);
    const [log] = await db.select().from(snowEventLog).where(eq(snowEventLog.snowEventId, id));
    expect(log.text).toContain("hand, ice_melt");
    await lockAndBuild(id);
    expect(await lines(id, aspen)).toEqual([
      { rateKey: "rate_hand_shovel", quantity: 28, unit: "HR", rateCents: 7500 },
      { rateKey: "rate_ice_melt", quantity: 400, unit: "LB", rateCents: 125 },
      { rateKey: "rate_ice_melt_application", quantity: 4, unit: "HR", rateCents: 8500 },
    ]);

    await ourCrew(await storm(), birch, { services: [{ method: "atv", hours: 2 }] });
    const second = await storm();
    await ourCrew(second, birch, { services: [{ method: "atv", hours: 2 }, { method: "plow", hours: 1 }] });
    await lockAndBuild(second);
    expect(await lines(second, birch)).toEqual([
      { rateKey: "rate_atv", quantity: 2, unit: "HR", rateCents: 10000 },
      { rateKey: "rate_plow_truck", quantity: 1, unit: "HR", rateCents: 16000 },
    ]);
  });

  it("keeps the single method body, validates services and applies the team rule", async () => {
    const id = await storm();
    const legacy = await ourCrew(id, aspen, { method: "hand" });
    expect(legacy.status).toBe(201);
    expect(legacy.body).toMatchObject({ methods: ["hand"], status: "waiting" });
    for (const body of [
      { method: "hand", services: [{ method: "atv" }] },
      { services: [{ method: "hand" }, { method: "hand" }] },
      { services: [{ method: "hand" }], iceMeltLbs: 10 },
      { services: [] },
      { addAnyway: true, services: [{ method: "hand" }], reason: "x" },
    ]) expect((await ourCrew(id, birch, body)).status, JSON.stringify(body)).toBe(400);
    expect((await add(id, { customerId: birch, teamId: walks, services: [{ method: "plow" }] })).status).toBe(422);
    const ice = await add(id, { customerId: birch, teamId: walks, services: [{ method: "hand" }, { method: "ice_melt" }] });
    expect(ice.status, JSON.stringify(ice.body)).toBe(201);
    expect(ice.body).toMatchObject({ methods: ["hand", "ice_melt"], status: "waiting", enteredByOffice: false });
    expect((await add(id, { customerId: birch, teamId: walks, services: [{ method: "hand" }] })).status).toBe(409);
  });

  it("completes a waiting logged stop on pounds alone and bills them", async () => {
    const id = await storm();
    const stop = (await ourCrew(id, aspen, { services: [{ method: "ice_melt" }] })).body;
    expect(stop.status).toBe("waiting");
    expect((await action(stop.id, { action: "ice", lbs: 50 })).status).toBe(200);
    expect(await stopRow(stop.id)).toMatchObject({ status: "done", enteredByOffice: true, skipReason: null });
    await lockAndBuild(id);
    expect(await lines(id, aspen)).toEqual([{ rateKey: "rate_ice_melt", quantity: 50, unit: "LB", rateCents: 125 }]);
    expect((await group(id, aspen)).missingServices).toEqual([]);

    const sheet = await storm("run_sheets");
    const waiting = (await add(sheet, { customerId: aspen, teamId: walks, reason: "x", services: [{ method: "ice_melt" }] })).body;
    await action(waiting.id, { action: "ice", lbs: 50 });
    expect((await stopRow(waiting.id)).status).toBe("waiting");
  });

  it("changes services and removes hand-added stops, office only and unlocked only", async () => {
    const id = await storm();
    const stop = (await add(id, { customerId: aspen, teamId: walks, iceMeltLbs: 20,
      services: [{ method: "hand", hours: 1 }, { method: "ice_melt", hours: 1 }] })).body;
    expect((await action(stop.id, { action: "services", methods: ["hand", "plow"] })).status).toBe(422);
    expect((await action(stop.id, { action: "services", methods: ["hand", "hand"] })).status).toBe(400);
    const changed = await action(stop.id, { action: "services", methods: ["snowblower"] });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(await stopRow(stop.id)).toMatchObject({ methods: ["snowblower"], iceMeltLbs: null });
    expect(await workRows(stop.id)).toHaveLength(0);
    const [impact] = await db.select().from(snowEventPropertyImpacts).where(eq(snowEventPropertyImpacts.snowEventId, id));
    expect(impact.serviceTypes).toEqual(["Snowblower"]);
    for (const body of [{ action: "services", methods: ["hand"] }, { action: "remove" }])
      expect((await action(stop.id, body, "crew_supervisor")).status).toBe(403);

    const [plannedStop] = await db.insert(snowRunStops).values({ id: planned, companyId: company, snowEventId: id,
      teamId: walks, customerId: birch, methods: ["hand"], sortOrder: 5 }).returning();
    expect((await action(plannedStop.id, { action: "remove" })).status).toBe(400);
    expect((await action(stop.id, { action: "remove" })).status).toBe(200);
    expect(await stopRow(stop.id)).toBeUndefined();
    expect(await db.select().from(snowEventPropertyImpacts).where(and(
      eq(snowEventPropertyImpacts.snowEventId, id), eq(snowEventPropertyImpacts.customerId, aspen)))).toHaveLength(0);

    await request(app()).post(`/api/snow-events/${id}/lock`);
    for (const body of [{ action: "services", methods: ["hand"] }, { action: "remove" }])
      expect((await action(plannedStop.id, body)).status).toBe(400);
  });

  it("lists missing services, blocks invoices and unblocks on hours or a drop", async () => {
    const id = await storm();
    const a = (await ourCrew(id, aspen, { services: [{ method: "hand", hours: 2 }, { method: "atv" }, { method: "plow" }] })).body;
    // A zero-hour row with people counts as missing and keeps its row id.
    await action(a.id, { action: "work", method: "plow", people: 3, hours: 0 });
    for (const customerId of [flat, none]) {
      const s = (await ourCrew(id, customerId, { services: [{ method: "hand", hours: 1 }, { method: "atv" }] })).body;
      expect(s.status).toBe("done");
    }
    await lockAndBuild(id);
    const [plow] = (await workRows(a.id)).filter(w => w.method === "plow");
    expect((await group(id, aspen)).missingServices).toEqual([
      { stopId: a.id, method: "atv", stopWorkId: null, suggestedHours: null, onlyService: false },
      { stopId: a.id, method: "plow", stopWorkId: plow.id, suggestedHours: null, onlyService: false },
    ]);
    expect((await group(id, flat)).missingServices).toEqual([]);
    expect((await group(id, none)).missingServices).toEqual([]);
    expect((await review(id)).summary.missingServiceCount).toBe(2);
    const blocked = await invoice(id);
    expect(blocked.status).toBe(409);
    expect(blocked.body.message).toBe("Cannot create invoices: hours missing for Aspen. Fix them on Review first.");

    expect((await drop(id, a.id, "hand")).status).toBe(409);
    expect((await drop(id, a.id, "atv", other)).status).toBe(404);
    const dropped = await drop(id, a.id, "atv");
    expect(dropped.status, JSON.stringify(dropped.body)).toBe(200);
    expect(dropped.body.summary.missingServiceCount).toBe(1);
    expect((await stopRow(a.id)).methods).toEqual(["hand", "plow"]);
    expect((await invoice(id)).status).toBe(409);
    expect((await request(app()).patch(`/api/snow-events/${id}/billing/work/${plow.id}`).send({ hours: 1 })).status).toBe(200);
    const created = await invoice(id);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.created).toBe(1);

    // Invoiced customers are settled: nothing listed, nothing droppable, nothing blocked.
    await db.update(snowRunStops).set({ methods: ["hand", "plow", "skid"] }).where(eq(snowRunStops.id, a.id));
    expect((await group(id, aspen)).missingServices).toEqual([]);
    expect((await drop(id, a.id, "skid")).status).toBe(409);
    expect((await invoice(id)).status).toBe(201);
  });

  it("refuses to drop the only service and clears a zero-hour row when dropping", async () => {
    const id = await storm();
    const only = (await ourCrew(id, birch, { method: "atv" })).body;
    await db.update(snowRunStops).set({ status: "done", enteredByOffice: true }).where(eq(snowRunStops.id, only.id));
    const two = (await ourCrew(id, aspen, { services: [{ method: "hand", hours: 1 }, { method: "atv" }] })).body;
    await action(two.id, { action: "work", method: "atv", people: 2, hours: 0 });
    await lockAndBuild(id);
    const refused = await drop(id, only.id, "atv");
    expect(refused.status).toBe(409);
    expect(refused.body.message).toContain("only service");
    expect((await drop(id, two.id, "atv")).status).toBe(200);
    expect((await workRows(two.id)).map(w => w.method)).toEqual(["hand"]);
    expect((await lines(id, aspen)).map(l => l.rateKey)).toEqual(["rate_hand_shovel"]);
  });
});
