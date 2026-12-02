import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { companies, users, customers, seasons, agreements, agreementTerms, termScopeLines, snowPeople, snowTeams,
  snowPlanNeeds, snowTeamStops, snowSiteSettings, snowEvents, snowRunStops, snowEventPropertyImpacts, snowEventLog,
  snowTeamMembers, subcontractors, companyUsers, ticketTypes, ticketTypeStatuses, tickets, pool as schemaPool } from "@workspace/db";
import { db, pool } from "../db";
import { registerSnowRoutes } from "./snow";
import { impactCompletion } from "../services/snowRuns";
import { issueMobileToken } from "../mobileAuth";
import { stormDepth, triggeredMethods, canMoveRunStop, runStopAction, stormTiming } from "../../../../lib/db/src/snowRunContracts";

vi.mock("../services/invoiceFeature", () => ({ isInvoiceCenterEnabled: vi.fn(async () => false) }));
vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });
const company = randomUUID(), otherCompany = randomUUID(), season = randomUUID(), otherSeason = randomUUID();
const office = randomUUID(), fieldUser = randomUUID(), subUser = randomUUID(), outsider = randomUUID();
const leader = randomUUID(), member = randomUUID(), sub = randomUUID();
const walks = randomUUID(), alternate = randomUUID(), plow = randomUUID(), subTeam = randomUUID(), wrongSeasonTeam = randomUUID();
const sites = Array.from({ length: 5 }, () => randomUUID()), foreignSite = randomUUID();
const agreementIds = sites.map(() => randomUUID()), termIds = sites.map(() => randomUUID());
let eventId: string;
function app(role = "admin", userId = office, companyId = company) {
  const instance = express();
  instance.use(express.json());
  instance.use((req, _res, next) => {
    Object.assign(req, { isAuthenticated: () => true, user: { id: userId, activeCompanyId: companyId, activeRole: role } });
    next();
  });
  registerSnowRoutes(instance);
  return instance;
}
const sheets = (id = eventId) => `/api/snow-events/${id}/run-sheets`;
const action = (id: string, input: object, role = "admin", userId = office) =>
  request(app(role, userId)).patch(`/api/snow/run-stops/${id}`).send(input);
const getStops = async (teamId = walks) => (await request(app()).get(sheets())).body.teams.find((t: { id: string }) => t.id === teamId).stops;
async function create(depth: number | null = 1, timing = "overnight") {
  return request(app()).post("/api/snow-events").send({ snowRange: '1-2"', eventStartDateTime: "2026-11-30T04:00:00Z", timing,
    ...(depth == null ? {} : { reportedTotalInches: depth }) });
}
describe("SN5 storm run sheets with real transactions", () => {
  beforeAll(async () => {
    const ddl = readFileSync(new URL("../../../../.migration-backup/migrations/0112_snow_run_sheets.sql", import.meta.url), "utf8");
    await db.execute(sql.raw(ddl)); await db.execute(sql.raw(ddl));
    await db.execute(sql.raw(readFileSync(new URL("../../../../.migration-backup/migrations/0115_snow_multiple_teams.sql", import.meta.url), "utf8")));
    await db.insert(companies).values([{ id: company, name: "Synthetic storm company", slug: company, phone: "303-555-0100" },
      { id: otherCompany, name: "Synthetic foreign company", slug: otherCompany }]);
    await db.insert(users).values([office, fieldUser, subUser, outsider].map(id => ({ id, name: "Synthetic snow user", passwordHash: "not-a-login" })));
    await db.insert(companyUsers).values([office, fieldUser, subUser, outsider].map(userId => ({ companyId: company, userId, role: "crew_supervisor" as const })));
    await db.insert(seasons).values([{ id: season, companyId: company, name: "Current", startDate: "2026-01-01", endDate: "2027-12-31" },
      { id: otherSeason, companyId: company, name: "Other season", startDate: "2024-01-01", endDate: "2024-12-31" }]);
    await db.insert(customers).values([...sites.map((id, i) => ({ id, companyId: company, name: `Synthetic site ${i}`,
      street: "1 Synthetic", city: "Test", state: "CO", zip: "80000" })),
      { id: foreignSite, companyId: otherCompany, name: "Synthetic foreign site", street: "2 Test", city: "Test", state: "CO", zip: "80000" }]);
    await db.insert(agreements).values(agreementIds.map((id, i) => ({ id, companyId: company, customerId: sites[i] })));
    await db.insert(agreementTerms).values(termIds.map((id, i) => ({ id, companyId: company, agreementId: agreementIds[i], seasonLabel: "Synthetic snow",
      line: "snow" as const, billingType: "time_and_materials" as const, status: "signed" as const, startDate: "2025-01-01", endDate: "2099-12-31",
      snowTriggers: "Synthetic trigger", snowWalksInches: i === 1 ? null : i === 2 ? 4 : 0, snowDrivesInches: 3 })));
    await db.insert(termScopeLines).values(termIds.flatMap(termId => ["snow_walks", "snow_drives", "ice_melt"].map(serviceKey =>
      ({ companyId: company, termId, serviceKey, line: "snow" as const }))));
    await db.insert(snowPeople).values([{ id: leader, companyId: company, name: "Lead", userId: office },
      { id: member, companyId: company, name: "Member", userId: fieldUser }]);
    await db.insert(subcontractors).values({ id: sub, companyId: company, name: "Synthetic Sub", hasAppLogin: true, userId: subUser });
    await db.insert(snowTeams).values([
      { id: walks, companyId: company, seasonId: season, name: "Walks", kind: "crew", leaderPersonId: leader, methods: ["hand", "snowblower", "ice_melt"] },
      { id: alternate, companyId: company, seasonId: season, name: "Alternate", kind: "crew", leaderPersonId: leader, methods: ["hand", "snowblower"] },
      { id: plow, companyId: company, seasonId: season, name: "Plow", kind: "crew", leaderPersonId: leader, methods: ["plow", "skid"] },
      { id: subTeam, companyId: company, seasonId: season, name: "Sub", kind: "subcontractor", subcontractorId: sub, methods: ["ice_melt"] },
      { id: wrongSeasonTeam, companyId: company, seasonId: otherSeason, name: "Old", kind: "crew", leaderPersonId: leader, methods: ["hand"] },
    ]);
    // Assign leader to a single team for current-user access tests.
    await db.update(snowTeams).set({ leaderPersonId: member }).where(inArray(snowTeams.id, [alternate, plow]));
    await db.insert(snowTeamMembers).values({ companyId: company, teamId: walks, personId: member });
    // member would otherwise own multiple teams: use a distinct unlinked leader.
    const unlinked = randomUUID();
    await db.insert(snowPeople).values({ id: unlinked, companyId: company, name: "Unlinked lead" });
    await db.update(snowTeams).set({ leaderPersonId: unlinked }).where(inArray(snowTeams.id, [alternate, plow]));
    await db.insert(snowPlanNeeds).values([
      ...sites.slice(0, 3).flatMap(customerId => [{ companyId: company, seasonId: season, customerId, method: "hand" as const, teamId: walks },
        { companyId: company, seasonId: season, customerId, method: "ice_melt" as const, teamId: walks }]),
      { companyId: company, seasonId: season, customerId: sites[0], method: "snowblower", teamId: walks, triggerOverrideInches: 5, overrideReason: "Synthetic override" },
      { companyId: company, seasonId: season, customerId: sites[0], method: "plow", teamId: plow },
      { companyId: company, seasonId: season, customerId: sites[3], method: "ice_melt", teamId: subTeam },
    ]);
    await db.insert(snowTeamStops).values([
      ...sites.slice(0, 3).map((customerId, sortOrder) => ({ companyId: company, teamId: walks, customerId, sortOrder })),
      { companyId: company, teamId: plow, customerId: sites[0], sortOrder: 0 },
      { companyId: company, teamId: subTeam, customerId: sites[3], sortOrder: 0 },
    ]);
    await db.insert(snowSiteSettings).values([
      { companyId: company, customerId: sites[1], priorityTag: "open_by_7am", notes: "Gate code from office" },
      { companyId: company, customerId: sites[0], priorityTag: "daytime_traffic" },
    ]);
  });
  afterAll(async () => {
    await db.delete(companies).where(inArray(companies.id, [company, otherCompany]));
    await db.delete(users).where(inArray(users.id, [office, fieldUser, subUser, outsider]));
    await Promise.all([pool.end(), schemaPool.end()]);
  });
  it("builds separate stops for two plow teams at trigger depth and mirrors service union plus summed labor", async () => {
    const second = randomUUID();
    await db.insert(snowTeams).values({ id: second, companyId: company, seasonId: season, name: "Second plow", kind: "crew", leaderPersonId: leader, methods: ["plow"] });
    const url = `/api/snow/plan/needs/${sites[4]}?season=${season}`;
    expect((await request(app()).put(url).send({ needs: [
      { method: "plow", teamId: plow, scopeNote: "Front" }, { method: "plow", teamId: second, scopeNote: "Back" },
    ] })).status).toBe(200);
    const created = await create(3);
    expect(created.status).toBe(200);
    const id = created.body.id;
    const result = (await request(app()).get(sheets(id))).body;
    const stops = [plow, second].map(team => result.teams.find((t: { id: string }) => t.id === team).stops.find((s: { customerId: string }) => s.customerId === sites[4]));
    expect(stops.map(s => s.scopeNotes.plow)).toEqual(["Front", "Back"]);
    for (const [index, stop] of stops.entries()) {
      expect(stop.methods).toEqual(["plow"]);
      expect((await action(stop.id, { action: "times", arrivedAt: "2026-11-30T05:00:00Z", leftAt: index ? "2026-11-30T07:00:00Z" : "2026-11-30T06:00:00Z" })).status).toBe(200);
    }
    const [impact] = await db.select().from(snowEventPropertyImpacts).where(and(eq(snowEventPropertyImpacts.snowEventId, id), eq(snowEventPropertyImpacts.customerId, sites[4])));
    expect(impact.serviceTypes).toEqual(["Plow"]);
    expect(Number(impact.laborHours)).toBe(3);
    // Restore the shared fixture for predecessor cases.
    await db.delete(snowEvents).where(eq(snowEvents.id, id));
    await request(app()).put(url).send({ needs: [] });
    await db.delete(snowTeams).where(eq(snowTeams.id, second));
  });
  it("evaluates any accumulation, unstated and override depths; ice rides along or runs alone", () => {
    expect(triggeredMethods([{ method: "hand", effectiveTrigger: 0 }, { method: "ice_melt", effectiveTrigger: null }], 0))
      .toEqual({ methods: ["hand", "ice_melt"], unclearTrigger: false });
    expect(triggeredMethods([{ method: "hand", effectiveTrigger: null }], 0).unclearTrigger).toBe(true);
    expect(triggeredMethods([{ method: "hand", effectiveTrigger: 5 }, { method: "ice_melt", effectiveTrigger: null }], 3).methods).toEqual([]);
    expect(triggeredMethods([{ method: "ice_melt", effectiveTrigger: null }], 0).methods).toEqual(["ice_melt"]);
    expect(stormDepth.safeParse(-1).success).toBe(false);
    expect(stormTiming.parse("")).toBeUndefined();
    expect(runStopAction.safeParse({ action: "arrive", lbs: 1 }).success).toBe(false);
    expect(runStopAction.safeParse({ action: "times", arrivedAt: "2026-11-30T03:00:00Z", leftAt: "2026-11-30T02:00:00Z" }).success).toBe(false);
  });
  it("uses the same builder for preview/create; snapshots timing, Colorado season and missing-depth flags", async () => {
    const preview = await request(app()).get("/api/snow-events").query({ preview: JSON.stringify({
      eventStartDateTime: "2026-11-30T04:00:00Z", reportedTotalInches: 1, timing: "overnight" }) });
    expect(preview.status).toBe(200);
    expect(preview.body.teams.find((t: { id: string }) => t.id === walks).stops.map((s: { customerId: string }) => s.customerId)).toEqual([sites[1], sites[0]]);
    expect(await db.select().from(snowEvents).where(eq(snowEvents.companyId, company))).toHaveLength(0);
    const created = await create();
    expect(created.status).toBe(200);
    eventId = created.body.id;
    expect(created.body).toMatchObject({ seasonId: season, triggerInches: 1, timing: "overnight" });
    expect((await getStops()).map((s: { customerId: string }) => s.customerId)).toEqual([sites[1], sites[0]]);
    expect((await getStops())[0]).toMatchObject({ unclearTrigger: true, methods: ["hand", "ice_melt"], siteNotes: "Gate code from office" });
    const data = (await request(app()).get(sheets())).body;
    expect(data.companyPhone).toBe("303-555-0100");
    expect(data.teams.find((t: { id: string }) => t.id === walks).belowTrigger[0].customerId).toBe(sites[2]);
    expect(data.teams.find((t: { id: string }) => t.id === subTeam).stops).toHaveLength(1);
  });
  it("keeps timing ties stable for daytime and weekend", async () => {
    for (const [timing, expected] of [["daytime", [sites[0], sites[1], sites[2]]], ["weekend", [sites[0], sites[2], sites[1]]]] as const) {
      const result = await create(5, timing);
      const data = await request(app()).get(sheets(result.body.id));
      expect(data.body.teams.find((t: { id: string }) => t.id === walks).stops.map((s: { customerId: string }) => s.customerId)).toEqual(expected);
    }
  });
  it("raising depth only adds stops/methods; decreasing and later plan reorders do not rewrite snapshots", async () => {
    const before = await getStops();
    await db.update(snowTeamStops).set({ sortOrder: 9 }).where(and(eq(snowTeamStops.teamId, walks), eq(snowTeamStops.customerId, sites[0])));
    await db.update(snowSiteSettings).set({ priorityTag: "daytime_traffic" }).where(and(eq(snowSiteSettings.companyId, company), eq(snowSiteSettings.customerId, sites[1])));
    expect((await request(app()).patch(`/api/snow-events/${eventId}`).send({ reportedTotalInches: 5 })).status).toBe(200);
    const raised = await getStops();
    expect(raised.slice(0, 2).map((s: { id: string }) => s.id)).toEqual(before.map((s: { id: string }) => s.id));
    expect(raised[2].customerId).toBe(sites[2]);
    expect(raised.find((s: { customerId: string }) => s.customerId === sites[0]).methods).toContain("snowblower");
    await request(app()).patch(`/api/snow-events/${eventId}`).send({ reportedTotalInches: 0, timing: "weekend" });
    expect((await getStops()).map((s: { id: string }) => s.id)).toEqual(raised.map((s: { id: string }) => s.id));
    await request(app()).patch(`/api/snow-events/${eventId}`).send({ eventNotes: "Omission preserves all storm metadata" });
    expect((await db.select().from(snowEvents).where(eq(snowEvents.id, eventId)))[0]).toMatchObject({ triggerInches: 0, timing: "weekend", seasonId: season });
  });
  it("validates moves by methods and season, retaining provenance and unique destination membership", async () => {
    const stop = (await getStops()).find((s: { customerId: string }) => s.customerId === sites[0]);
    expect(canMoveRunStop(["hand", "ice_melt"], ["hand"])).toBe(true);
    expect((await action(stop.id, { action: "move", toTeamId: plow })).status).toBe(422);
    expect((await action(stop.id, { action: "move", toTeamId: wrongSeasonTeam })).status).toBe(422);
    expect((await action(stop.id, { action: "move", toTeamId: alternate })).status).toBe(200);
    expect((await getStops(alternate))[0]).toMatchObject({ id: stop.id, movedFromTeamId: walks });
    expect((await action(stop.id, { action: "move", toTeamId: walks })).status).toBe(200);
  });
  it("enforces one on-site stop per sheet under concurrent arrival; actions append logs", async () => {
    const stops = await getStops();
    const results = await Promise.all(stops.slice(0, 2).map((s: { id: string }) => action(s.id, { action: "arrive" })));
    expect(results.map(r => r.status)).toEqual([200, 200]);
    const after = await getStops();
    expect(after.filter((s: { status: string }) => s.status === "on_site")).toHaveLength(1);
    expect(after.filter((s: { status: string }) => s.status === "done")).toHaveLength(1);
    const on = after.find((s: { status: string }) => s.status === "on_site");
    expect((await action(on.id, { action: "leave" })).status).toBe(200);
    const log = await request(app()).get(`/api/snow-events/${eventId}/log`);
    expect(log.body.some((e: { text: string }) => e.text.includes("automatically"))).toBe(true);
  });
  it("mirrors service union, decimal hours and ice usage; preserves ticketed and hand-added rows", async () => {
    const stops = await getStops();
    const walkStop = stops.find((s: { customerId: string }) => s.customerId === sites[0]);
    const plowStop = (await getStops(plow))[0];
    await action(walkStop.id, { action: "times", arrivedAt: "2026-11-30T03:00:00Z", leftAt: "2026-11-30T04:00:00Z" });
    await action(plowStop.id, { action: "times", arrivedAt: "2026-11-30T04:00:00Z", leftAt: "2026-11-30T04:45:00Z" });
    await action(walkStop.id, { action: "ice", lbs: 25 });
    const impact = (await db.select().from(snowEventPropertyImpacts).where(and(
      eq(snowEventPropertyImpacts.snowEventId, eventId), eq(snowEventPropertyImpacts.customerId, sites[0]))))[0];
    expect(impact).toMatchObject({ runSheetManaged: true, laborHours: "1.75", materialUsed: "25 lbs" });
    expect(impact.serviceTypes.sort()).toEqual(["Hand Shovel", "Snowblower", "Ice Melt", "Plow"].sort());
    await db.update(snowEventPropertyImpacts).set({ billingStatus: "ticket_created", laborHours: "99" }).where(eq(snowEventPropertyImpacts.id, impact.id));
    await action(walkStop.id, { action: "ice", lbs: 50 });
    expect((await db.select().from(snowEventPropertyImpacts).where(eq(snowEventPropertyImpacts.id, impact.id)))[0].laborHours).toBe("99");
    await db.insert(snowEventPropertyImpacts).values({ companyId: company, snowEventId: eventId, customerId: sites[4], serviceTypes: ["Plow"], laborHours: "8" });
    const add = await request(app()).post(`/api/snow-events/${eventId}/run-stops`).send({ customerId: sites[4], teamId: walks, method: "hand", reason: "Synthetic extra work" });
    expect(add.status).toBe(201);
    expect((await db.select().from(snowEventPropertyImpacts).where(and(eq(snowEventPropertyImpacts.snowEventId, eventId),
      eq(snowEventPropertyImpacts.customerId, sites[4]))))[0]).toMatchObject({ runSheetManaged: false, laborHours: "8", serviceTypes: ["Plow"] });
    expect((await request(app()).patch(`/api/snow-events/${eventId}/impacts/${impact.id}`).send({ laborHours: "123" })).status).toBe(422);
  });
  it("only makes managed impacts ticket-eligible when all their stops are done/skipped; manual rows retain eligibility", async () => {
    const eligible = await impactCompletion(company, eventId);
    expect(eligible({ customerId: sites[0], runSheetManaged: true })).toBe(true);
    expect(eligible({ customerId: sites[3], runSheetManaged: true })).toBe(false);
    expect(eligible({ customerId: sites[4], runSheetManaged: false })).toBe(true);
    const stop = (await getStops(subTeam))[0];
    expect((await action(stop.id, { action: "skip", reason: "Customer requested no service" })).status).toBe(200);
    expect((await impactCompletion(company, eventId))({ customerId: sites[3], runSheetManaged: true })).toBe(true);
  });
  it("supports below-trigger Add anyway, office up/ice entries and validates one-off foreign IDs", async () => {
    const created = await create(0);
    const id = created.body.id;
    const response = await request(app()).post(`/api/snow-events/${id}/run-stops`).send({ customerId: sites[2], teamId: walks, addAnyway: true, reason: "Office dispatch" });
    expect(response.status).toBe(201);
    expect(response.body.methods).toEqual(["hand", "ice_melt"]);
    expect((await action(response.body.id, { action: "up" })).status).toBe(200);
    expect((await request(app()).post(`/api/snow-events/${id}/run-stops`).send({ customerId: foreignSite, teamId: walks, method: "hand", reason: "test" })).status).toBe(422);
    expect((await request(app()).post(`/api/snow-events/${id}/run-stops`).send({ customerId: sites[4], teamId: wrongSeasonTeam, method: "hand", reason: "test" })).status).toBe(422);
    await db.delete(snowEvents).where(eq(snowEvents.id, id));
  });
  it("generates tickets for completed/skipped managed properties and manual impacts only, idempotently", async () => {
    const typeId = randomUUID();
    await db.insert(ticketTypes).values({ id: typeId, companyId: company, name: "Invoice", typeKey: "invoice" });
    await db.insert(ticketTypeStatuses).values({ ticketTypeId: typeId, name: "Pending Invoice", displayOrder: 0 });
    const created = await create(1);
    const id = created.body.id;
    const data = (await request(app()).get(sheets(id))).body;
    const completed = data.teams.find((t: { id: string }) => t.id === walks).stops.find((s: { customerId: string }) => s.customerId === sites[0]);
    await action(completed.id, { action: "times", arrivedAt: "2026-11-30T01:00:00Z", leftAt: "2026-11-30T02:00:00Z" });
    await request(app()).post(`/api/snow-events/${id}/impacts`).send({ customerId: sites[4], serviceTypes: ["Plow"] });
    const result = await request(app()).post(`/api/snow-events/${id}/generate-tickets`);
    expect(result.status).toBe(200);
    expect(result.body.created).toBe(2);
    expect(result.body.tickets.map((t: { customerId: string }) => t.customerId).sort()).toEqual([sites[0], sites[4]].sort());
    expect((await request(app()).post(`/api/snow-events/${id}/generate-tickets`)).status).toBe(400);
    expect(await db.select().from(tickets).where(eq(tickets.ticketTypeId, typeId))).toHaveLength(2);
    const pending = data.teams.find((t: { id: string }) => t.id === walks).stops.find((s: { customerId: string }) => s.customerId === sites[1]);
    await action(pending.id, { action: "skip", reason: "Synthetic skip" });
    expect((await request(app()).post(`/api/snow-events/${id}/generate-tickets`)).body.created).toBe(1);
    await db.delete(snowEvents).where(eq(snowEvents.id, id));
  });
  it("does not build until depth is supplied; normalizes blanks and validates company/date/enum/ownership", async () => {
    const created = await create(null);
    expect(created.status).toBe(200);
    const id = created.body.id;
    expect((await request(app()).get(sheets(id))).body.progress.total).toBe(0);
    expect((await request(app()).patch(`/api/snow-events/${id}`).send({ trigger_inches: 0 })).status).toBe(200);
    expect((await request(app()).get(sheets(id))).body.progress.total).toBeGreaterThan(0);
    expect((await request(app()).patch(`/api/snow-events/${id}`).set("X-Company-Id", otherCompany).send({ reportedTotalInches: 5 })).status).toBe(409);
    expect((await request(app()).patch(`/api/snow-events/${id}`).send({ companyId: otherCompany })).status).toBe(400);
    expect((await request(app()).patch(`/api/snow-events/${id}`).send({ timing: "invalid" })).status).toBe(400);
    expect((await request(app()).post("/api/snow-events").send({ eventStartDateTime: "invalid", snowRange: '1-2"' })).status).toBe(400);
    const noSeason = await request(app()).post("/api/snow-events").send({ eventStartDateTime: "2030-01-01T00:00:00Z", snowRange: '1-2"', reportedTotalInches: 1 });
    expect(noSeason.body.seasonId).toBeNull();
    // The instant is Jan 1 UTC but still Dec 31 Colorado: selects the earlier season.
    const colorado = await request(app()).post("/api/snow-events").send({ eventStartDateTime: "2025-01-01T01:00:00Z", snowRange: '1-2"' });
    expect(colorado.body.seasonId).toBe(otherSeason);
    await db.delete(snowEvents).where(inArray(snowEvents.id, [id, noSeason.body.id, colorado.body.id]));
  });
  it.each(["A destination", "Z destination"])("accumulates both teams' newly triggered methods after a move, with %s processed in either order", async name => {
    await db.update(snowTeams).set({ name, methods: ["hand", "snowblower", "plow"] }).where(eq(snowTeams.id, alternate));
    const needs: typeof snowPlanNeeds.$inferInsert[] = [
      { companyId: company, seasonId: season, customerId: sites[4], method: "hand", teamId: walks, scopeNote: "Frozen hand scope" },
      { companyId: company, seasonId: season, customerId: sites[4], method: "snowblower", teamId: walks,
        triggerOverrideInches: 5, overrideReason: "Synthetic override", scopeNote: "Snowblower scope" },
      { companyId: company, seasonId: season, customerId: sites[4], method: "plow", teamId: alternate, scopeNote: "Plow scope" },
    ];
    await db.insert(snowPlanNeeds).values(needs);
    await db.insert(snowTeamStops).values([walks, alternate].map(teamId => ({
      companyId: company, teamId, customerId: sites[4], sortOrder: 30 })));
    const created = await create(1);
    const id = created.body.id;
    try {
      const sheet = (await request(app()).get(sheets(id))).body;
      const source = sheet.teams.find((t: { id: string }) => t.id === walks).stops.find((s: { customerId: string }) => s.customerId === sites[4]);
      expect(source.methods).toEqual(["hand"]);
      expect((await action(source.id, { action: "move", toTeamId: alternate })).status).toBe(200);
      const [moved] = await db.select().from(snowRunStops).where(eq(snowRunStops.id, source.id));
      expect((await request(app()).patch(`/api/snow-events/${id}`).send({ reportedTotalInches: 5 })).status).toBe(200);
      const rows = await db.select().from(snowRunStops).where(and(eq(snowRunStops.snowEventId, id), eq(snowRunStops.customerId, sites[4])));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: source.id, teamId: alternate, movedFromTeamId: walks, sortOrder: moved.sortOrder,
        scopeNotes: { hand: "Frozen hand scope", snowblower: "Snowblower scope", plow: "Plow scope" } });
      expect([...rows[0].methods].sort()).toEqual(["hand", "plow", "snowblower"]);
      const [impact] = await db.select().from(snowEventPropertyImpacts).where(and(eq(snowEventPropertyImpacts.snowEventId, id),
        eq(snowEventPropertyImpacts.customerId, sites[4])));
      expect([...impact.serviceTypes].sort()).toEqual(["Hand Shovel", "Plow", "Snowblower"]);
    } finally {
      await db.delete(snowEvents).where(eq(snowEvents.id, id));
      await db.delete(snowPlanNeeds).where(and(eq(snowPlanNeeds.companyId, company), eq(snowPlanNeeds.customerId, sites[4])));
      await db.delete(snowTeamStops).where(and(eq(snowTeamStops.companyId, company), eq(snowTeamStops.customerId, sites[4])));
      await db.update(snowTeams).set({ name: "Alternate", methods: ["hand", "snowblower"] }).where(eq(snowTeams.id, alternate));
    }
  });
  it("rejects NULL-incomplete state and foreign-company references at the database boundary", async () => {
    const created = await create(null);
    const snowEventId = created.body.id;
    const base = { companyId: company, snowEventId, teamId: walks, customerId: sites[0], methods: ["hand"], sortOrder: 0 };
    // CHECK(NULL) passes in PostgreSQL unless paired fields explicitly require non-NULL.
    await expect(db.insert(snowRunStops).values({ ...base, status: "done" })).rejects.toThrow();
    await expect(db.insert(snowRunStops).values({ ...base, status: "on_site" })).rejects.toThrow();
    await expect(db.insert(snowRunStops).values({ ...base, status: "skipped", skipReason: null })).rejects.toThrow();
    await expect(db.insert(snowRunStops).values({ ...base, oneOff: true, oneOffReason: null })).rejects.toThrow();
    await expect(db.insert(snowRunStops).values({ ...base, customerId: foreignSite })).rejects.toThrow();
    await db.delete(snowEvents).where(eq(snowEvents.id, snowEventId));
  });
  it("scopes my-run-sheet to leader, member or subcontractor; denies other teams/company and office-only times", async () => {
    // Ensure the event under test is the latest; all fixtures share start date.
    await db.update(snowEvents).set({ eventStartDateTime: new Date("2026-12-01T12:00:00Z") }).where(eq(snowEvents.id, eventId));
    for (const [userId, expected] of [[office, walks], [fieldUser, walks], [subUser, subTeam]]) {
      const response = await request(app("field", userId)).get("/api/snow/my-run-sheet");
      expect(response.status).toBe(200);
      expect(response.body.teams.map((t: { id: string }) => t.id)).toEqual([expected]);
    }
    expect((await request(app("field", outsider)).get("/api/snow/my-run-sheet")).body).toBeNull();
    const stop = (await getStops())[0];
    expect((await action(stop.id, { action: "ice", lbs: 2 }, "field", outsider)).status).toBe(403);
    expect((await action(stop.id, { action: "times", arrivedAt: "2026-11-30T01:00:00Z", leftAt: "2026-11-30T02:00:00Z" }, "field", fieldUser)).status).toBe(403);
    expect((await action(stop.id, { action: "ice", lbs: 2 }, "field", fieldUser)).status).toBe(200);
    expect((await request(app("field_manager")).get(sheets())).status).toBe(200);
    expect((await request(app("field_manager")).post(`/api/snow-events/${eventId}/run-stops`).send({})).status).toBe(403);
    expect((await request(app("admin", office, otherCompany)).get(sheets())).status).toBe(404);
    const token = await issueMobileToken(fieldUser, company, "Synthetic SN5");
    const mobile = await request(app()).get("/api/snow/my-run-sheet").auth(token.rawToken, { type: "bearer" });
    expect(mobile.status).toBe(200);
    expect(mobile.body.teams.map((t: { id: string }) => t.id)).toEqual([walks]);
  });
  it("locked events reject every run write and event patch; malformed actions do not append logs", async () => {
    const stop = (await getStops())[0];
    const before = await db.select().from(snowEventLog).where(eq(snowEventLog.snowEventId, eventId));
    expect((await action(stop.id, { action: "skip", reason: "" })).status).toBe(400);
    expect(await db.select().from(snowEventLog).where(eq(snowEventLog.snowEventId, eventId))).toHaveLength(before.length);
    expect((await request(app()).post(`/api/snow-events/${eventId}/lock`)).status).toBe(200);
    for (const input of [{ action: "arrive" }, { action: "leave" }, { action: "up" }, { action: "ice", lbs: 2 },
      { action: "move", toTeamId: alternate }, { action: "skip", reason: "test" },
      { action: "times", arrivedAt: "2026-11-30T01:00:00Z", leftAt: "2026-11-30T02:00:00Z" }]) {
      expect((await action(stop.id, input)).status).toBe(400);
    }
    expect((await request(app()).patch(`/api/snow-events/${eventId}`).send({ reportedTotalInches: 9 })).status).toBe(400);
    expect((await request(app()).post(`/api/snow-events/${eventId}/run-stops`).send({ customerId: sites[4], teamId: walks, method: "hand", reason: "test" })).status).toBe(400);
    expect((await request(app()).delete(`/api/snow-events/${eventId}`)).status).toBe(400);
  });
});
