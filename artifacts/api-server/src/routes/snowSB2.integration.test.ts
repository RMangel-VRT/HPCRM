import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import {
  companies, users, companyUsers, customers, seasons, agreements, agreementTerms, termRates,
  snowPeople, snowTeams, snowEvents, snowBillingLines,
  pool as schemaPool,
} from "@workspace/db";
import { db, pool } from "../db";
import { registerSnowRoutes } from "./snow";

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });

const company = randomUUID();
const otherCompany = randomUUID();
const season = randomUUID();
const adminUser = randomUUID();
const fieldUser = randomUUID();
const billingTaggedFieldUser = randomUUID();
const leader = randomUUID();
const crewTeam = randomUUID();

const aspen = randomUUID();
const collegeHills = randomUUID();
const wellman = randomUUID();
const flatRateSite = randomUUID();
const noContractSite = randomUUID();

const agrAspen = randomUUID();
const termAspen = randomUUID();
const agrCollege = randomUUID();
const termCollege = randomUUID();
const agrWellman = randomUUID();
const termWellman = randomUUID();
const agrFlat = randomUUID();
const termFlat = randomUUID();

function app(role = "admin", userId = adminUser, companyId = company, activeTags: string[] = []) {
  const instance = express();
  instance.use(express.json());
  instance.use((req, _res, next) => {
    Object.assign(req, {
      isAuthenticated: () => true,
      user: { id: userId, activeCompanyId: companyId, activeRole: role, activeTags },
    });
    next();
  });
  registerSnowRoutes(instance);
  return instance;
}

describe("SB2 — Review pricing from contracts, editable billing lines, accumulation check, and RBAC", () => {
  beforeAll(async () => {
    const ddl = readFileSync(new URL("../../../../.migration-backup/migrations/0120_snow_billing_lines.sql", import.meta.url), "utf8");
    await db.execute(sql.raw(ddl));
    await db.execute(sql.raw(ddl));

    await db.insert(companies).values([
      { id: company, name: "Synthetic SB2 Co", slug: company, phone: "303-555-0299" },
      { id: otherCompany, name: "Synthetic SB2 Other", slug: otherCompany },
    ]);
    await db.insert(users).values([
      { id: adminUser, name: "Admin SB2", passwordHash: "not-a-login" },
      { id: fieldUser, name: "Field SB2", passwordHash: "not-a-login" },
      { id: billingTaggedFieldUser, name: "Billing Field SB2", passwordHash: "not-a-login" },
    ]);
    await db.insert(companyUsers).values([
      { companyId: company, userId: adminUser, role: "admin" },
      { companyId: company, userId: fieldUser, role: "crew_supervisor" },
      { companyId: company, userId: billingTaggedFieldUser, role: "crew_supervisor", tags: ["billing"] },
    ]);
    await db.insert(seasons).values({
      id: season, companyId: company, name: "Snow 26/27", startDate: "2026-10-01", endDate: "2027-05-01",
    });
    await db.insert(customers).values([
      { id: aspen, companyId: company, name: "Aspen Townhomes", street: "100 Aspen Way", city: "Aurora", state: "CO", zip: "80012" },
      { id: collegeHills, companyId: company, name: "College Hills", street: "200 Hill Rd", city: "Westminster", state: "CO", zip: "80031" },
      { id: wellman, companyId: company, name: "Wellman Creek", street: "300 Creek Ln", city: "Boulder", state: "CO", zip: "80301" },
      { id: flatRateSite, companyId: company, name: "Flatirons Flat Rate", street: "400 Flat Rd", city: "Loveland", state: "CO", zip: "80537" },
      { id: noContractSite, companyId: company, name: "No Contract Site", street: "500 Bare St", city: "Denver", state: "CO", zip: "80202" },
    ]);

    await db.insert(agreements).values([
      { id: agrAspen, companyId: company, customerId: aspen },
      { id: agrCollege, companyId: company, customerId: collegeHills },
      { id: agrWellman, companyId: company, customerId: wellman },
      { id: agrFlat, companyId: company, customerId: flatRateSite },
    ]);
    await db.insert(agreementTerms).values([
      {
        id: termAspen, companyId: company, agreementId: agrAspen, seasonLabel: "2027 snow contract",
        line: "snow" as const, billingType: "time_and_materials" as const, snowPricing: "time_and_materials" as const, status: "signed" as const,
        startDate: "2026-10-01", endDate: "2027-05-01",
      },
      {
        id: termCollege, companyId: company, agreementId: agrCollege, seasonLabel: "2027 snow contract",
        line: "snow" as const, billingType: "time_and_materials" as const, snowPricing: "time_and_materials" as const, status: "active" as const,
        startDate: "2026-10-01", endDate: "2027-05-01",
      },
      {
        id: termWellman, companyId: company, agreementId: agrWellman, seasonLabel: "2027 snow contract",
        line: "snow" as const, billingType: "time_and_materials" as const, snowPricing: "time_and_materials" as const, status: "renewed" as const,
        startDate: "2026-10-01", endDate: "2027-05-01",
      },
      {
        id: termFlat, companyId: company, agreementId: agrFlat, seasonLabel: "2027 snow contract",
        line: "snow" as const, billingType: "equal_monthly" as const, snowPricing: "flat_rate" as const, status: "signed" as const,
        startDate: "2026-10-01", endDate: "2027-05-01",
      },
    ]);

    await db.insert(termRates).values([
      // Aspen real 2027 snow rates
      { companyId: company, termId: termAspen, rateKey: "rate_hand_shovel", line: "snow", category: "snow", label: "Hand shovel", unit: "HR", minimum: "1 hour minimum, billed in 30-minute increments", priceCents: 7500, sortOrder: 1 },
      { companyId: company, termId: termAspen, rateKey: "rate_plow_truck", line: "snow", category: "snow", label: "Plow truck", unit: "HR", minimum: "3 hour minimum", priceCents: 14500, sortOrder: 2 },
      { companyId: company, termId: termAspen, rateKey: "rate_ice_melt", line: "snow", category: "snow", label: "Ice melt", unit: "LB", minimum: "50 lb minimum", priceCents: 155, sortOrder: 3 },
      { companyId: company, termId: termAspen, rateKey: "rate_holiday", line: "snow", category: "snow", label: "Holiday rate", unit: "HR", minimum: null, priceCents: null, priceText: "1.5x Normal Rates", sortOrder: 4 },
      // College Hills: unparseable minimum on plow, missing atv rate
      { companyId: company, termId: termCollege, rateKey: "rate_plow_truck", line: "snow", category: "snow", label: "Plow truck", unit: "HR", minimum: "Per push custom", priceCents: 15000, sortOrder: 1 },
    ]);

    await db.insert(snowPeople).values({ id: leader, companyId: company, name: "Lead SB2", userId: adminUser });
    await db.insert(snowTeams).values({
      id: crewTeam, companyId: company, seasonId: season, name: "Shovel Crew 1", kind: "crew",
      leaderPersonId: leader, methods: ["hand", "plow", "atv", "ice_melt"],
    });
  });

  afterAll(async () => {
    await db.delete(companies).where(inArray(companies.id, [company, otherCompany]));
    await db.delete(users).where(inArray(users.id, [adminUser, fieldUser, billingTaggedFieldUser]));
    await Promise.all([pool.end(), schemaPool.end()]);
  });

  it("Aspen Dec 2 fixture prices at $4,220, accumulation check adds $75 for other covered customers, unticking excludes from total, and rebuild preserves edits/adds/unticks", async () => {
    const created = await request(app()).post("/api/snow-events").send({
      eventName: "Dec 2 storm",
      snowRange: '2-4"',
      eventStartDateTime: "2026-12-02T11:30:00Z", // 4:30 AM America/Denver on Dec 2, 2026
      reportedTotalInches: 2.5,
      timing: "overnight",
      entryMode: "log",
    });
    expect(created.status).toBe(200);
    const eventId = created.body.id as string;

    // Add Aspen stop under Our crew: 8 people x 6 hr hand + 400 lb ice melt
    const stopRes = await request(app()).post(`/api/snow-events/${eventId}/run-stops`).send({
      customerId: aspen, teamId: null, method: "hand",
    });
    expect(stopRes.status).toBe(201);
    const stopId = stopRes.body.id as string;
    expect((await request(app()).patch(`/api/snow/run-stops/${stopId}`).send({ action: "work", method: "hand", people: 8, hours: 6 })).status).toBe(200);
    expect((await request(app()).patch(`/api/snow/run-stops/${stopId}`).send({ action: "ice", lbs: 400 })).status).toBe(200);

    // Also add flat-rate customer and no-contract customer done stops
    const flatStop = await request(app()).post(`/api/snow-events/${eventId}/run-stops`).send({
      customerId: flatRateSite, teamId: null, method: "hand",
    });
    expect(flatStop.status).toBe(201);
    await request(app()).patch(`/api/snow/run-stops/${flatStop.body.id}`).send({ action: "work", method: "hand", people: 2, hours: 3 });

    const noContractStop = await request(app()).post(`/api/snow-events/${eventId}/run-stops`).send({
      customerId: noContractSite, teamId: null, method: "hand",
    });
    expect(noContractStop.status).toBe(201);
    await request(app()).patch(`/api/snow/run-stops/${noContractStop.body.id}`).send({ action: "work", method: "hand", people: 1, hours: 2 });

    // Build billing lines BEFORE lock -> verify Aspen $4,220, flat rate 0 lines, no contract 0 lines
    const build1 = await request(app()).post(`/api/snow-events/${eventId}/billing/build`);
    expect(build1.status).toBe(200);
    expect(build1.body.stormDate).toBe("2026-12-02");
    expect(build1.body.holiday).toEqual({ isHoliday: false, name: null });
    expect(build1.body.summary.includedTotalCents).toBe(422000);
    expect(build1.body.summary.missingRateCount).toBe(0);
    expect(build1.body.checks).toHaveLength(0);

    const aspenGroup = build1.body.customers.find((c: { customerId: string }) => c.customerId === aspen);
    expect(aspenGroup).toMatchObject({
      customerName: "Aspen Townhomes",
      seasonLabel: "2027 snow contract",
      billingBasis: "time_and_materials",
      teamSummary: "Our crew, 8 people",
      subtotalCents: 422000,
    });
    expect(aspenGroup.lines).toHaveLength(2);
    expect(aspenGroup.lines[0]).toMatchObject({
      kind: "service", quantity: "48.00", unit: "HR", rateCents: 7500, amountCents: 360000, edited: false,
    });
    expect(aspenGroup.lines[1]).toMatchObject({
      kind: "ice_melt", quantity: "400.00", unit: "LB", rateCents: 155, amountCents: 62000, edited: false,
    });

    const flatGroup = build1.body.customers.find((c: { customerId: string }) => c.customerId === flatRateSite);
    expect(flatGroup).toMatchObject({ billingBasis: "flat_rate", lines: [], subtotalCents: 0 });

    const noContractGroup = build1.body.customers.find((c: { customerId: string }) => c.customerId === noContractSite);
    expect(noContractGroup).toMatchObject({ billingBasis: "no_contract", lines: [], subtotalCents: 0 });

    // Changing hours on an unedited line before lock and rebuilding reprices it
    await request(app()).patch(`/api/snow/run-stops/${stopId}`).send({ action: "work", method: "hand", people: 8, hours: 7 });
    const buildAfterHours = await request(app()).post(`/api/snow-events/${eventId}/billing/build`);
    expect(buildAfterHours.body.summary.includedTotalCents).toBe(482000); // 56*75 + 620 = 4200 + 620 = 4820
    // Restore to 6 hours for the Aspen fixture
    await request(app()).patch(`/api/snow/run-stops/${stopId}`).send({ action: "work", method: "hand", people: 8, hours: 6 });
    const buildRestored = await request(app()).post(`/api/snow-events/${eventId}/billing/build`);
    expect(buildRestored.body.summary.includedTotalCents).toBe(422000);

    // Lock storm -> billing lines remain editable after lock!
    expect((await request(app()).post(`/api/snow-events/${eventId}/lock`)).status).toBe(200);

    // Toggle accumulation check ON ($75, unserviced) via PATCH even after lock -> builds check lines for College Hills & Wellman Creek (covered & unserviced), NOT Aspen or flatRateSite (serviced) or noContractSite (uncovered)
    const patchCheck = await request(app()).patch(`/api/snow-events/${eventId}`).send({
      accumulationCheckEnabled: true,
      accumulationCheckCents: 7500,
      accumulationCheckScope: "unserviced",
    });
    expect(patchCheck.status).toBe(200);

    const reviewWithChecks = await request(app()).get(`/api/snow-events/${eventId}/billing`);
    expect(reviewWithChecks.status).toBe(200);
    expect(reviewWithChecks.body.checks.map((c: { customerId: string }) => c.customerId).sort()).toEqual([collegeHills, wellman].sort());
    expect(reviewWithChecks.body.checks[0]).toMatchObject({
      kind: "check",
      description: "Accumulation check \u2013 Dec 2, 2026",
      detail: "Storm near the trigger depth; property checked and measured, no service needed",
      quantity: "1.00",
      unit: "EA",
      rateCents: 7500,
      included: true,
    });
    expect(reviewWithChecks.body.summary.includedTotalCents).toBe(422000 + 15000); // $4,370.00

    // Untick Wellman Creek -> excludes $75 from total
    const wellmanCheck = reviewWithChecks.body.checks.find((c: { customerId: string }) => c.customerId === wellman);
    const untickRes = await request(app()).patch(`/api/snow-events/${eventId}/billing/lines/${wellmanCheck.id}`).send({ included: false });
    expect(untickRes.status).toBe(200);
    expect(untickRes.body.included).toBe(false);

    const afterUntick = await request(app()).get(`/api/snow-events/${eventId}/billing`);
    expect(afterUntick.body.summary.includedTotalCents).toBe(422000 + 7500);
    expect(afterUntick.body.summary.includedChecksCount).toBe(1);
    expect(afterUntick.body.summary.totalChecksCount).toBe(2);

    // Edit Aspen hand line rate ($80/hr) -> sets edited=true
    const handLineId = afterUntick.body.customers.find((c: { customerId: string }) => c.customerId === aspen).lines[0].id;
    const editRes = await request(app()).patch(`/api/snow-events/${eventId}/billing/lines/${handLineId}`).send({ rateCents: 8000 });
    expect(editRes.status).toBe(200);
    expect(editRes.body).toMatchObject({ edited: true, rateCents: 8000, computedRateCents: 7500, amountCents: 384000 });

    // Add a custom line to Aspen
    const addRes = await request(app()).post(`/api/snow-events/${eventId}/billing/lines`).send({
      customerId: aspen, description: "Haul-off snow pile", quantity: "2", unit: "HR", rateCents: 10000,
    });
    expect(addRes.status).toBe(201);
    expect(addRes.body).toMatchObject({ kind: "added", quantity: "2.00", rateCents: 10000, amountCents: 20000, edited: false });
    const addedLineId = addRes.body.id as string;

    // Rebuild keeps edits, added lines, AND unticks!
    const rebuilt = await request(app()).post(`/api/snow-events/${eventId}/billing/build`);
    expect(rebuilt.status).toBe(200);
    const rebuiltAspen = rebuilt.body.customers.find((c: { customerId: string }) => c.customerId === aspen);
    expect(rebuiltAspen.lines.find((l: { id: string }) => l.id === handLineId)).toMatchObject({ edited: true, rateCents: 8000 });
    expect(rebuiltAspen.lines.find((l: { id: string }) => l.id === addedLineId)).toMatchObject({ kind: "added", description: "Haul-off snow pile" });
    expect(rebuilt.body.checks.find((c: { customerId: string }) => c.customerId === wellman)).toMatchObject({ included: false });

    // Restoring computed rate clears edited flag (SB4d: quantity is edited via work endpoints, not line PATCH)
    const restoreRes = await request(app()).patch(`/api/snow-events/${eventId}/billing/lines/${handLineId}`).send({
      rateCents: 7500,
    });
    expect(restoreRes.status).toBe(200);
    expect(restoreRes.body.edited).toBe(false);

    // Deleting computed line is refused (422); deleting added line succeeds (204)
    expect((await request(app()).delete(`/api/snow-events/${eventId}/billing/lines/${handLineId}`)).status).toBe(422);
    expect((await request(app()).delete(`/api/snow-events/${eventId}/billing/lines/${addedLineId}`)).status).toBe(204);

    // Switching check scope to "all" includes all 4 covered snow customers (including serviced Aspen & flatRateSite)
    expect((await request(app()).patch(`/api/snow-events/${eventId}`).send({ accumulationCheckScope: "all" })).status).toBe(200);
    const allChecks = await request(app()).get(`/api/snow-events/${eventId}/billing`);
    expect(allChecks.body.checks.map((c: { customerId: string }) => c.customerId).sort()).toEqual(
      [aspen, collegeHills, wellman, flatRateSite].sort(),
    );
    // Wellman untick is still preserved!
    expect(allChecks.body.checks.find((c: { customerId: string }) => c.customerId === wellman).included).toBe(false);
  });

  it("applies holiday multiplier on Dec 25, flags missing rates and unparseable minimums, and enforces RBAC (field refused, canSeeBilling allowed)", async () => {
    const xmas = await request(app()).post("/api/snow-events").send({
      eventName: "Christmas storm",
      snowRange: '2-4"',
      eventStartDateTime: "2026-12-25T13:00:00Z", // 6:00 AM America/Denver on Dec 25, 2026
      reportedTotalInches: 3,
      entryMode: "log",
    });
    expect(xmas.status).toBe(200);
    const eventId = xmas.body.id as string;

    // Aspen: hand 2x3 hr + 100 lb ice melt (holiday 1.5x on hand only, not ice melt)
    const s1 = await request(app()).post(`/api/snow-events/${eventId}/run-stops`).send({ customerId: aspen, teamId: null, method: "hand" });
    await request(app()).patch(`/api/snow/run-stops/${s1.body.id}`).send({ action: "work", method: "hand", people: 2, hours: 3 });
    await request(app()).patch(`/api/snow/run-stops/${s1.body.id}`).send({ action: "ice", lbs: 100 });

    // College Hills: plow (unparseable minimum) + atv (missing rate)
    const s2 = await request(app()).post(`/api/snow-events/${eventId}/run-stops`).send({ customerId: collegeHills, teamId: null, method: "plow" });
    await request(app()).patch(`/api/snow/run-stops/${s2.body.id}`).send({ action: "work", method: "plow", people: 1, hours: 2 });
    await request(app()).patch(`/api/snow/run-stops/${s2.body.id}`).send({ action: "work", method: "atv", people: 1, hours: 1.5 });

    // Field role without billing tag is refused (403)
    expect((await request(app("crew_supervisor", fieldUser)).post(`/api/snow-events/${eventId}/billing/build`)).status).toBe(403);
    expect((await request(app("field_manager", fieldUser)).get(`/api/snow-events/${eventId}/billing`)).status).toBe(403);

    // Company header mismatch is refused (409)
    expect((await request(app()).post(`/api/snow-events/${eventId}/billing/build`).set("X-Company-Id", otherCompany)).status).toBe(409);

    // Billing-tagged field user (canSeeBilling) IS allowed
    const buildRes = await request(app("crew_supervisor", billingTaggedFieldUser, company, ["billing"]))
      .post(`/api/snow-events/${eventId}/billing/build`);
    expect(buildRes.status).toBe(200);
    expect(buildRes.body.holiday).toEqual({ isHoliday: true, name: "Christmas Day" });
    expect(buildRes.body.summary.holidayApplied).toBe(true);
    expect(buildRes.body.summary.missingRateCount).toBe(1);
    expect(buildRes.body.summary.unparsedMinimumCount).toBe(1);

    const aspenLines = buildRes.body.customers.find((c: { customerId: string }) => c.customerId === aspen).lines;
    expect(aspenLines[0]).toMatchObject({ rateCents: 11250, quantity: "6.00", amountCents: 67500 }); // 75 * 1.5 = 112.50
    expect(aspenLines[1]).toMatchObject({ rateCents: 155, quantity: "100.00", amountCents: 15500 }); // NOT multiplied

    const collegeLines = buildRes.body.customers.find((c: { customerId: string }) => c.customerId === collegeHills).lines;
    expect(collegeLines.find((l: { method: string }) => l.method === "plow").flags).toEqual(["minimum_unparsed"]);
    expect(collegeLines.find((l: { method: string }) => l.method === "atv")).toMatchObject({ rateCents: null, flags: ["no_rate"] });

    // Verify rows persisted in snow_billing_lines
    const persisted = await db.select().from(snowBillingLines).where(eq(snowBillingLines.snowEventId, eventId));
    expect(persisted).toHaveLength(4);
  });
});
