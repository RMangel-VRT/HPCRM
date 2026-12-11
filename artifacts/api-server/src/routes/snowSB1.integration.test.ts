import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  companies, users, customers, seasons, agreements, agreementTerms, termScopeLines,
  snowPeople, snowTeams, snowTeamMembers, snowPlanNeeds, snowTeamStops,
  snowEvents, snowRunStops, snowStopWork, snowEventPropertyImpacts,
  companyUsers, pool as schemaPool,
} from "@workspace/db";
import { db, pool } from "../db";
import { registerSnowRoutes } from "./snow";
import { OUR_CREW_TEAM_ID, computeSuggestedHours, runImpactTotals } from "../../../../lib/db/src/snowRunContracts";
import { coverageMismatches } from "../../../../lib/db/src/snowPlanContracts";

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });

const company = randomUUID();
const season = randomUUID();
const office = randomUUID();
const fieldUser = randomUUID();
const leader = randomUUID();
const member = randomUUID();
const walks = randomUUID();
const altTeam = randomUUID();
const aspen = randomUUID();
const otherSite = randomUUID();
const agr1 = randomUUID();
const term1 = randomUUID();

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

describe("SB1 storm entry mode, Our crew stops, work rows, impacts mirror, and coverage fix", () => {
  beforeAll(async () => {
    const ddl = readFileSync(new URL("../../../../.migration-backup/migrations/0119_snow_stop_work.sql", import.meta.url), "utf8");
    await db.execute(sql.raw(ddl));
    await db.execute(sql.raw(ddl));
    await db.insert(companies).values({ id: company, name: "Synthetic SB1 Co", slug: company, phone: "303-555-0199" });
    await db.insert(users).values([
      { id: office, name: "Office SB1", passwordHash: "not-a-login" },
      { id: fieldUser, name: "Field SB1", passwordHash: "not-a-login" },
    ]);
    await db.insert(companyUsers).values([
      { companyId: company, userId: office, role: "admin" },
      { companyId: company, userId: fieldUser, role: "crew_supervisor" },
    ]);
    await db.insert(seasons).values({ id: season, companyId: company, name: "Snow 26/27", startDate: "2026-10-01", endDate: "2027-05-01" });
    await db.insert(customers).values([
      { id: aspen, companyId: company, name: "Aspen Townhomes", street: "100 Aspen Way", city: "Aurora", state: "CO", zip: "80012" },
      { id: otherSite, companyId: company, name: "College Hills", street: "200 Hill Rd", city: "Westminster", state: "CO", zip: "80031" },
    ]);
    await db.insert(agreements).values({ id: agr1, companyId: company, customerId: aspen });
    await db.insert(agreementTerms).values({
      id: term1, companyId: company, agreementId: agr1, seasonLabel: "26/27 Snow",
      line: "snow", billingType: "time_and_materials", status: "signed",
      startDate: "2026-10-01", endDate: "2027-05-01", snowTriggers: "Walks 2\", Drives 4\"",
      snowWalksInches: 2, snowDrivesInches: 4,
    });
    await db.insert(termScopeLines).values([
      { companyId: company, termId: term1, serviceKey: "snow_walks", line: "snow" },
      { companyId: company, termId: term1, serviceKey: "snow_drives", line: "snow" },
      { companyId: company, termId: term1, serviceKey: "ice_melt", line: "snow" },
    ]);
    await db.insert(snowPeople).values([
      { id: leader, companyId: company, name: "Lead SB1", userId: office },
      { id: member, companyId: company, name: "Field Member", userId: fieldUser },
    ]);
    await db.insert(snowTeams).values([
      { id: walks, companyId: company, seasonId: season, name: "Shovel Crew 1", kind: "crew", leaderPersonId: leader, methods: ["hand", "ice_melt"] },
      { id: altTeam, companyId: company, seasonId: season, name: "Shovel Crew 2", kind: "crew", leaderPersonId: leader, methods: ["hand", "snowblower", "ice_melt"] },
    ]);
    await db.insert(snowTeamMembers).values({ companyId: company, teamId: walks, personId: member });
    await db.insert(snowPlanNeeds).values([
      { companyId: company, seasonId: season, customerId: aspen, method: "hand", teamId: walks },
    ]);
    await db.insert(snowTeamStops).values({ companyId: company, teamId: walks, customerId: aspen, sortOrder: 0 });
  });

  afterAll(async () => {
    await db.delete(companies).where(eq(companies.id, company));
    await db.delete(users).where(inArray(users.id, [office, fieldUser]));
    await Promise.all([pool.end(), schemaPool.end()]);
  });

  it("treats ice_melt as covered when another method is planned, and missing only when nothing is planned", () => {
    expect(coverageMismatches(["snow_walks", "snow_drives", "ice_melt"], ["hand", "plow"])).toEqual({
      uncoveredMethods: [],
      missingAreas: [],
    });
    expect(coverageMismatches(["ice_melt"], [])).toEqual({
      uncoveredMethods: [],
      missingAreas: ["ice_melt"],
    });
  });

  it("computes suggestedHours rounded to 0.25 and summarizes work + ice melt in runImpactTotals", () => {
    expect(computeSuggestedHours("2026-12-02T05:00:00Z", "2026-12-02T06:10:00Z", 0)).toBe(1.25);
    expect(computeSuggestedHours("2026-12-02T05:00:00Z", "2026-12-02T06:10:00Z", 1)).toBeNull();
    expect(computeSuggestedHours(null, null, 0)).toBeNull();
    const totals = runImpactTotals([{
      methods: ["hand"],
      status: "done",
      arrivedAt: null,
      leftAt: null,
      iceMeltLbs: "400",
      work: [{ method: "hand", people: 8, hours: 6 }],
    }]);
    expect(totals).toEqual({
      serviceTypes: ["Hand Shovel", "Ice Melt"],
      laborHours: "Hand 8\u00d76 hr",
      materialUsed: "Ice melt 400 lb",
    });
  });

  it("Dec 2 Aspen fixture: log mode builds no sheets, Our crew stop + work + ice melt + lock", async () => {
    const createRes = await request(app()).post("/api/snow-events").send({
      eventName: "Dec 2 storm",
      snowRange: '2-4"',
      eventStartDateTime: "2026-12-02T11:30:00Z",
      reportedTotalInches: 2.5,
      timing: "overnight",
      entryMode: "log",
    });
    expect(createRes.status).toBe(200);
    expect(createRes.body.entryMode).toBe("log");
    const eventId = createRes.body.id as string;

    // No run sheets built on create
    const initialSheets = await request(app()).get(`/api/snow-events/${eventId}/run-sheets`);
    expect(initialSheets.status).toBe(200);
    expect(initialSheets.body.teams.every((t: { stops: unknown[] }) => t.stops.length === 0)).toBe(true);

    // Raising depth in log mode still builds no sheets
    const depthRes = await request(app()).patch(`/api/snow-events/${eventId}`).send({ reportedTotalInches: 4 });
    expect(depthRes.status).toBe(200);
    const afterDepth = await request(app()).get(`/api/snow-events/${eventId}/run-sheets`);
    expect(afterDepth.body.teams.every((t: { stops: unknown[] }) => t.stops.length === 0)).toBe(true);

    // Add Aspen Townhomes under "Our crew" (null team) with default reason
    const stopRes = await request(app()).post(`/api/snow-events/${eventId}/run-stops`).send({
      customerId: aspen,
      teamId: null,
      method: "hand",
    });
    expect(stopRes.status).toBe(201);
    expect(stopRes.body).toMatchObject({ teamId: null, oneOff: true, oneOffReason: "Logged by office", status: "waiting" });
    const stopId = stopRes.body.id as string;

    // Duplicate Our crew stop for same property is refused (409)
    const dupRes = await request(app()).post(`/api/snow-events/${eventId}/run-stops`).send({
      customerId: aspen,
      teamId: null,
      method: "hand",
    });
    expect(dupRes.status).toBe(409);

    // Record work: 8 people x 6 hr -> marks waiting stop done with enteredByOffice=true
    const workRes = await request(app()).patch(`/api/snow/run-stops/${stopId}`).send({
      action: "work", method: "hand", people: 8, hours: 6,
    });
    expect(workRes.status).toBe(200);

    // Record 400 lb ice melt
    const iceRes = await request(app()).patch(`/api/snow/run-stops/${stopId}`).send({
      action: "ice", lbs: 400,
    });
    expect(iceRes.status).toBe(200);

    // Read run sheets -> "Our crew" lane with work row + 400 lb
    const sheetsRes = await request(app()).get(`/api/snow-events/${eventId}/run-sheets`);
    expect(sheetsRes.status).toBe(200);
    const ourCrewLane = sheetsRes.body.teams.find((t: { id: string }) => t.id === OUR_CREW_TEAM_ID);
    expect(ourCrewLane).toBeTruthy();
    expect(ourCrewLane.name).toBe("Our crew");
    expect(ourCrewLane.stops).toHaveLength(1);
    expect(ourCrewLane.stops[0]).toMatchObject({
      id: stopId,
      teamId: null,
      status: "done",
      enteredByOffice: true,
      iceMeltLbs: "400",
      suggestedHours: null,
    });
    expect(ourCrewLane.stops[0].work).toEqual([
      expect.objectContaining({ method: "hand", people: 8, hours: 6 }),
    ]);

    // Impacts mirror summarizes work and ice melt
    const [impact] = await db.select().from(snowEventPropertyImpacts).where(and(
      eq(snowEventPropertyImpacts.snowEventId, eventId),
      eq(snowEventPropertyImpacts.customerId, aspen),
    ));
    expect(impact).toMatchObject({
      runSheetManaged: true,
      laborHours: "Hand 8\u00d76 hr",
      materialUsed: "Ice melt 400 lb",
    });

    // Lock storm -> refuses further work/ice/stop changes
    const lockRes = await request(app()).post(`/api/snow-events/${eventId}/lock`);
    expect(lockRes.status).toBe(200);
    expect(lockRes.body.status).toBe("locked");
    expect((await request(app()).patch(`/api/snow/run-stops/${stopId}`).send({ action: "work", method: "hand", people: 5, hours: 3 })).status).toBe(400);
    expect((await request(app()).post(`/api/snow-events/${eventId}/run-stops`).send({ customerId: otherSite, teamId: null, method: "hand" })).status).toBe(400);
  });

  it("refuses Our crew in run-sheet mode, enforces mode switching, work upsert/delete, RBAC, and suggestedHours", async () => {
    // Create in log mode with one office stop, then switch log -> run_sheets
    const created = await request(app()).post("/api/snow-events").send({
      eventName: "Mode switch storm",
      snowRange: '2-4"',
      eventStartDateTime: "2026-12-05T11:00:00Z",
      reportedTotalInches: 3,
      entryMode: "log",
    });
    expect(created.status).toBe(200);
    const eventId = created.body.id as string;

    // Add a one-off stop on altTeam before switching
    const oneOff = await request(app()).post(`/api/snow-events/${eventId}/run-stops`).send({
      customerId: otherSite, teamId: altTeam, method: "hand",
    });
    expect(oneOff.status).toBe(201);

    // Switch log -> run_sheets while open: builds plan stops (aspen on walks) AND keeps existing oneOff stop
    const toSheets = await request(app()).patch(`/api/snow-events/${eventId}`).send({ entryMode: "run_sheets" });
    expect(toSheets.status).toBe(200);
    expect(toSheets.body.entryMode).toBe("run_sheets");

    const afterSwitch = await request(app()).get(`/api/snow-events/${eventId}/run-sheets`);
    const walksStops = afterSwitch.body.teams.find((t: { id: string }) => t.id === walks).stops;
    const altStops = afterSwitch.body.teams.find((t: { id: string }) => t.id === altTeam).stops;
    expect(walksStops.map((s: { customerId: string }) => s.customerId)).toEqual([aspen]);
    expect(altStops.map((s: { customerId: string }) => s.customerId)).toEqual([otherSite]);

    // Refuses Our crew stop in run_sheets mode
    expect((await request(app()).post(`/api/snow-events/${eventId}/run-stops`).send({
      customerId: otherSite, teamId: null, method: "hand", reason: "Try our crew",
    })).status).toBe(422);

    // Switching back to log when no work recorded is allowed and removes orphaned runSheetManaged impacts while keeping one-off impacts
    expect((await request(app()).patch(`/api/snow-events/${eventId}`).send({ entryMode: "log" })).status).toBe(200);
    const impactsAfterSwitchBack = await db.select().from(snowEventPropertyImpacts).where(eq(snowEventPropertyImpacts.snowEventId, eventId));
    expect(impactsAfterSwitchBack.map(i => i.customerId)).toEqual([otherSite]);
    // Switch back to run_sheets again
    expect((await request(app()).patch(`/api/snow-events/${eventId}`).send({ entryMode: "run_sheets" })).status).toBe(200);
    const walksStopId = (await request(app()).get(`/api/snow-events/${eventId}/run-sheets`))
      .body.teams.find((t: { id: string }) => t.id === walks).stops[0].id as string;

    // Field role is refused on work action (403)
    expect((await request(app("crew_supervisor", fieldUser)).patch(`/api/snow/run-stops/${walksStopId}`).send({
      action: "work", method: "hand", people: 2, hours: 1.5,
    })).status).toBe(403);

    // Enter times -> suggestedHours is computed (1h 10m -> 1.25 hr) and not stored in snow_stop_work
    expect((await request(app()).patch(`/api/snow/run-stops/${walksStopId}`).send({
      action: "times", arrivedAt: "2026-12-05T11:00:00Z", leftAt: "2026-12-05T12:10:00Z",
    })).status).toBe(200);
    const withTimes = (await request(app()).get(`/api/snow-events/${eventId}/run-sheets`))
      .body.teams.find((t: { id: string }) => t.id === walks).stops[0];
    expect(withTimes.suggestedHours).toBe(1.25);
    expect(withTimes.work).toEqual([]);
    expect(await db.select().from(snowStopWork).where(eq(snowStopWork.stopId, walksStopId))).toHaveLength(0);

    // Upsert work row -> suggestedHours becomes null
    expect((await request(app()).patch(`/api/snow/run-stops/${walksStopId}`).send({
      action: "work", method: "hand", people: 3, hours: 1.5,
    })).status).toBe(200);
    // Update same work row
    expect((await request(app()).patch(`/api/snow/run-stops/${walksStopId}`).send({
      action: "work", method: "hand", people: 4, hours: 2.25,
    })).status).toBe(200);
    const withWork = (await request(app()).get(`/api/snow-events/${eventId}/run-sheets`))
      .body.teams.find((t: { id: string }) => t.id === walks).stops[0];
    expect(withWork.suggestedHours).toBeNull();
    expect(withWork.work).toHaveLength(1);
    expect(withWork.work[0]).toMatchObject({ method: "hand", people: 4, hours: 2.25 });

    // Switching back to log is refused (409) once work is recorded
    expect((await request(app()).patch(`/api/snow-events/${eventId}`).send({ entryMode: "log" })).status).toBe(409);

    // Delete work row with hours: 0 and people: 1
    expect((await request(app()).patch(`/api/snow/run-stops/${walksStopId}`).send({
      action: "work", method: "hand", people: 1, hours: 0,
    })).status).toBe(200);
    expect(await db.select().from(snowStopWork).where(eq(snowStopWork.stopId, walksStopId))).toHaveLength(0);
  });
});
