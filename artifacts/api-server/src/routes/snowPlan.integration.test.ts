import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { companies, customers, seasons, agreements, agreementTerms, termScopeLines, snowPeople, snowTeams,
  snowPlanNeeds, snowTeamStops, customerMapLayers, customerDocuments, pool as schemaPool } from "@workspace/db";
import { db, pool } from "../db";
import { registerSnowRoutes } from "./snow";
import { coverageMismatches, effectiveTrigger, snowNeedsInput, snowSitePatch } from "../../../../lib/db/src/snowPlanContracts";

// Integration cases make several sequential requests against the networked development DB.
vi.setConfig({ testTimeout: 30_000 });
const company = randomUUID(), foreign = randomUUID(), season = randomUUID(), earlier = randomUUID(), future = randomUUID();
const parent = randomUUID(), child = randomUUID(), inherited = randomUUID(), uncovered = randomUUID(), foreignProperty = randomUUID();
const site = randomUUID(), next = randomUUID(), leader = randomUUID(), team = randomUUID(), plow = randomUUID(), oldTeam = randomUUID();
const agreement = randomUUID(), parentAgreement = randomUUID(), childAgreement = randomUUID(), futureAgreement = randomUUID();
const term = randomUUID(), parentTerm = randomUUID(), childTerm = randomUUID(), futureTerm = randomUUID();
function app(role = "admin", companyId = company) {
  const instance = express();
  instance.use(express.json());
  instance.use((req, _res, done) => {
    Object.assign(req, { isAuthenticated: () => true, user: { id: leader, activeCompanyId: companyId, activeRole: role } });
    done();
  });
  registerSnowRoutes(instance);
  return instance;
}
const plan = (selected = season) => `/api/snow/plan?season=${selected}`;
const needs = (id = site, selected = season) => `/api/snow/plan/needs/${id}?season=${selected}`;
const properties = [parent, child, inherited, uncovered, site, next];
describe("SN4 contract-backed snow planning with real transactions", () => {
  beforeAll(async () => {
    const ddl = readFileSync(new URL("../../../../.migration-backup/migrations/0111_snow_plan.sql", import.meta.url), "utf8");
    await db.execute(sql.raw(ddl)); await db.execute(sql.raw(ddl));
    await db.execute(sql.raw(readFileSync(new URL("../../../../.migration-backup/migrations/0115_snow_multiple_teams.sql", import.meta.url), "utf8")));
    await db.insert(companies).values([{ id: company, name: "Synthetic SN4", slug: company }, { id: foreign, name: "Synthetic foreign", slug: foreign }]);
    await db.insert(seasons).values([
      { id: season, companyId: company, name: "Current", startDate: "2026-01-01", endDate: "2027-12-31" },
      { id: earlier, companyId: company, name: "Earlier", startDate: "2025-01-01", endDate: "2025-12-31" },
      { id: future, companyId: company, name: "Future", startDate: "2090-01-01", endDate: "2090-12-31" },
    ]);
    await db.insert(customers).values([
      ...properties.map((id, i) => ({ id, companyId: company, name: `Synthetic site ${i}`, street: "1 Test", city: "Test", state: "CO", zip: "80000",
        parentCustomerId: [child, inherited].includes(id) ? parent : null })),
      { id: foreignProperty, companyId: foreign, name: "Foreign", street: "1 Test", city: "Test", state: "CO", zip: "80000" },
    ]);
    await db.insert(agreements).values([
      { id: agreement, companyId: company, customerId: site }, { id: parentAgreement, companyId: company, customerId: parent },
      { id: childAgreement, companyId: company, customerId: child }, { id: futureAgreement, companyId: company, customerId: next },
    ]);
    await db.insert(agreementTerms).values([
      { id: term, companyId: company, agreementId: agreement, seasonLabel: "Snow", line: "snow", billingType: "time_and_materials", status: "signed",
        startDate: "2025-01-01", endDate: "2099-12-31", snowTriggers: "Walks any, drives two", snowWalksInches: 0, snowDrivesInches: 2 },
      { id: parentTerm, companyId: company, agreementId: parentAgreement, seasonLabel: "Parent", line: "snow", billingType: "time_and_materials", status: "signed",
        startDate: "2025-01-01", endDate: "2099-12-31", snowTriggers: "Parent wording", snowWalksInches: 3, snowDrivesInches: 4 },
      { id: childTerm, companyId: company, agreementId: childAgreement, seasonLabel: "Own", line: "landscape", billingType: "time_and_materials", status: "signed",
        startDate: "2025-01-01", endDate: "2099-12-31" },
      { id: futureTerm, companyId: company, agreementId: futureAgreement, seasonLabel: "Future", line: "snow", billingType: "time_and_materials", status: "signed",
        startDate: "2090-01-01", endDate: "2090-12-31", snowTriggers: "Future wording" },
    ]);
    await db.insert(termScopeLines).values([
      ...["snow_walks", "snow_drives", "ice_melt"].map(serviceKey => ({ companyId: company, termId: term, serviceKey, line: "snow" as const })),
      { companyId: company, termId: parentTerm, serviceKey: "snow_walks", line: "snow" },
      { companyId: company, termId: futureTerm, serviceKey: "snow_drives", line: "snow" },
    ]);
    await db.insert(snowPeople).values({ id: leader, companyId: company, name: "Synthetic leader" });
    await db.insert(snowTeams).values([
      { id: team, companyId: company, seasonId: season, name: "Walks", kind: "crew", leaderPersonId: leader, methods: ["hand", "snowblower", "ice_melt"] },
      { id: plow, companyId: company, seasonId: season, name: "Plow", kind: "crew", leaderPersonId: leader, methods: ["plow"] },
      { id: oldTeam, companyId: company, seasonId: earlier, name: "Walks", kind: "crew", leaderPersonId: leader, methods: ["hand", "ice_melt"] },
    ]);
  });
  afterAll(async () => {
    await db.delete(companies).where(inArray(companies.id, [company, foreign]));
    await Promise.all([pool.end(), schemaPool.end()]);
  });
  it("lists exactly coverage at max(today, season start), with own-before-parent and no parent scope merge", async () => {
    const response = await request(app()).get(plan());
    expect(response.status).toBe(200);
    expect(response.body.properties.map((p: { id: string }) => p.id).sort()).toEqual([parent, inherited, site].sort());
    expect(response.body.properties.find((p: { id: string }) => p.id === inherited)).toMatchObject({
      contract: { termId: parentTerm, snowWalksInches: 3 }, areas: ["snow_walks"],
    });
    const futurePlan = await request(app()).get(plan(future));
    expect(futurePlan.status).toBe(200);
    expect(futurePlan.body.asOf).toBe("2090-01-01");
    expect(futurePlan.body.properties.some((p: { id: string }) => p.id === next)).toBe(true);
    await db.update(agreementTerms).set({ line: "snow", snowWalksInches: 1 }).where(eq(agreementTerms.id, childTerm));
    await db.insert(termScopeLines).values({ companyId: company, termId: childTerm, serviceKey: "snow_drives", line: "snow" });
    const own = (await request(app()).get(plan())).body.properties.find((p: { id: string }) => p.id === child);
    expect(own.contract.termId).toBe(childTerm);
    expect(own.areas).toEqual(["snow_drives"]);
  });
  it("checks every area/method mapping and effective override, contract and unstated triggers", () => {
    expect(coverageMismatches(["snow_walks"], ["hand", "snowblower", "atv"]).uncoveredMethods).toEqual([]);
    expect(coverageMismatches(["snow_alleys"], ["plow", "skid"]).uncoveredMethods).toEqual([]);
    expect(coverageMismatches(["snow_walks", "snow_drives", "ice_melt"], ["hand", "plow"])).toEqual({ uncoveredMethods: [], missingAreas: [] });
    expect(coverageMismatches(["snow_drives", "ice_melt"], ["hand"])).toEqual({ uncoveredMethods: ["hand"], missingAreas: ["snow_drives"] });
    expect(coverageMismatches(["ice_melt"], [])).toEqual({ uncoveredMethods: [], missingAreas: ["ice_melt"] });
    expect(coverageMismatches(["ice_melt"], ["ice_melt"])).toEqual({ uncoveredMethods: [], missingAreas: [] });
    const depths = { snowWalksInches: 0, snowDrivesInches: null };
    expect(effectiveTrigger({ method: "hand", triggerOverrideInches: 1.5 }, depths)).toBe(1.5);
    expect(effectiveTrigger({ method: "hand" }, depths)).toBe(0);
    expect(effectiveTrigger({ method: "plow" }, depths)).toBeNull();
    expect(effectiveTrigger({ method: "ice_melt", triggerOverrideInches: 2 }, depths)).toBeNull();
    expect(snowNeedsInput.safeParse({ needs: [{ method: "hand", triggerOverrideInches: 0 }] }).success).toBe(false);
    expect(snowNeedsInput.safeParse({ needs: [{ method: "hand", overrideReason: "why" }] }).success).toBe(false);
    expect(snowNeedsInput.safeParse({ needs: [{ method: "hand", triggerOverrideInches: 0, overrideReason: "door" }] }).success).toBe(true);
    expect(snowSitePatch.parse({})).toEqual({});
    expect(snowSitePatch.parse({ priorityTag: "", mapRequestedOn: "" })).toEqual({ priorityTag: undefined, mapRequestedOn: null });
  });
  it("adds first stops, retains need identity/order and removes only after the last need leaves", async () => {
    expect((await request(app()).put(needs()).send({ needs: [{ method: "hand", teamId: team }, { method: "ice_melt", teamId: team }] })).status).toBe(200);
    const before = await db.select().from(snowPlanNeeds).where(and(eq(snowPlanNeeds.companyId, company), eq(snowPlanNeeds.customerId, site)));
    const stops = () => db.select().from(snowTeamStops).where(and(eq(snowTeamStops.companyId, company), eq(snowTeamStops.teamId, team)));
    expect(await stops()).toHaveLength(1);
    expect((await request(app()).put(needs()).send({ needs: [{ method: "hand", teamId: team, scopeNote: "door" }] })).status).toBe(200);
    expect(await stops()).toHaveLength(1);
    const hand = (await db.select().from(snowPlanNeeds).where(eq(snowPlanNeeds.id, before.find(n => n.method === "hand")!.id)))[0];
    expect(hand.scopeNote).toBe("door");
    expect((await request(app()).patch(`/api/snow/plan/needs/${hand.id}/team`).send({ teamId: null })).status).toBe(200);
    expect(await stops()).toHaveLength(0);
    expect((await request(app()).patch(`/api/snow/plan/needs/${hand.id}/team`).send({ teamId: team })).status).toBe(200);
  });
  it("returns 409 with no mutation for invalid whole-set and single-chip assignments and cross-season teams", async () => {
    const before = await db.select().from(snowPlanNeeds).where(and(eq(snowPlanNeeds.companyId, company), eq(snowPlanNeeds.customerId, site)));
    for (const badTeam of [plow, oldTeam, randomUUID()]) {
      expect((await request(app()).put(needs()).send({ needs: [{ method: "hand", teamId: badTeam }] })).status).toBe(409);
      expect((await request(app()).patch(`/api/snow/plan/needs/${before[0].id}/team`).send({ teamId: badTeam })).status).toBe(409);
    }
    expect(await db.select().from(snowPlanNeeds).where(and(eq(snowPlanNeeds.companyId, company), eq(snowPlanNeeds.customerId, site)))).toEqual(before);
  });
  it("validates the exact reorder set and persists it through later saves", async () => {
    expect((await request(app()).put(needs(inherited)).send({ needs: [{ method: "hand", teamId: team }] })).status).toBe(200);
    const url = `/api/snow/teams/${team}/stops`;
    for (const ids of [[site], [site, site], [site, inherited, foreignProperty], [site, foreignProperty]]) {
      expect((await request(app()).put(url).send({ customerIds: ids })).status).toBe(409);
    }
    expect((await request(app()).put(url).send({ customerIds: [inherited, site] })).status).toBe(200);
    await request(app()).put(needs()).send({ needs: [{ method: "hand", teamId: team }, { method: "ice_melt", teamId: team }] });
    const current = (await request(app()).get(plan())).body.teams.find((t: { id: string }) => t.id === team);
    expect(current.stops.map((s: { customerId: string }) => s.customerId)).toEqual([inherited, site]);
    expect(current.propertyCount).toBe(2);
  });
  it("computes all readiness issues, overrides, missing contract depths, maps and invalid team capabilities", async () => {
    await request(app()).put(needs()).send({ needs: [
      { method: "hand", teamId: team, triggerOverrideInches: 1, overrideReason: "Entry", scopeNote: "Confirm walkway" },
      { method: "plow", teamId: plow }, { method: "ice_melt" },
    ] });
    await db.update(snowTeams).set({ methods: [] }).where(eq(snowTeams.id, team));
    let result = await request(app()).get(plan());
    const p = result.body.properties.find((p: { id: string }) => p.id === site);
    expect(p.issues.map((i: { code: string }) => i.code)).toContain("missing_team");
    expect(p.issues).toContainEqual({ code: "triggers", reason: "Entry" });
    expect(p.needs.find((n: { method: string }) => n.method === "hand").effectiveTrigger).toBe(1);
    expect(result.body.readiness.assignedNeeds).toBe(1);
    expect(result.body.readiness.totalNeeds).toBe(4);
    expect(result.body.readiness.equipment).toBe(1);
    const priorMaps = result.body.readiness.map;
    await db.insert(customerMapLayers).values([
      { companyId: company, customerId: site, category: "snow", name: "Inactive", layerType: "hand_shovel", kmlPath: "synthetic-only", isActive: "false" },
      { companyId: company, customerId: site, category: "community", name: "Community", layerType: "community_outline", kmlPath: "synthetic-only" },
    ]);
    expect((await request(app()).get(plan())).body.readiness.map).toBe(priorMaps);
    await db.insert(customerMapLayers).values({ companyId: company, customerId: site, category: "snow", name: "Active", layerType: "hand_shovel", kmlPath: "synthetic-only" });
    result = await request(app()).get(plan());
    expect(result.body.readiness.map).toBe(priorMaps - 1);
    await db.update(snowTeams).set({ methods: ["hand", "ice_melt", "snowblower"] }).where(eq(snowTeams.id, team));
  });
  it("projects only same-company/property snow-map documents newest first and counts either map kind", async () => {
    const ids = Array.from({ length: 5 }, () => randomUUID());
    const baseline = (await request(app()).get(plan())).body;
    const rows = [
      { id: ids[0], companyId: company, customerId: inherited, category: "snow_map", name: "Older", createdAt: new Date("2026-01-01") },
      { id: ids[1], companyId: company, customerId: inherited, category: "snow_map", name: "Newer", createdAt: new Date("2026-02-01") },
      { id: ids[2], companyId: company, customerId: inherited, category: "map", name: "Grounds" },
      { id: ids[3], companyId: foreign, customerId: foreignProperty, category: "snow_map", name: "Foreign" },
      { id: ids[4], companyId: company, customerId: uncovered, category: "snow_map", name: "Not in plan" },
    ];
    try {
      await db.insert(customerDocuments).values(rows.map(r => ({ ...r, filePath: "/objects/synthetic-sn7", fileType: "pdf", mimeType: "application/pdf" })));
      const result = (await request(app()).get(plan())).body;
      const property = result.properties.find((p: { id: string }) => p.id === inherited);
      expect(property.hasSnowMap).toBe(false);
      expect(property.snowMapDocuments.map((d: { id: string }) => d.id)).toEqual([ids[1], ids[0]]);
      expect(property.issues.some((i: { code: string }) => i.code === "map")).toBe(false);
      expect(result.readiness.map).toBe(baseline.readiness.map - 1);
      expect(property.snowMapDocuments[0]).toMatchObject({ category: "snow_map", customerId: inherited, companyId: company });
      expect(property.snowMapDocuments[0].openUrl).toContain("/documents/");
      expect(property.snowMapDocuments[0].downloadUrl).toContain("download=1");
      expect(property.snowMapDocuments[0]).not.toHaveProperty("filePath");
      for (const p of result.properties.filter((p: { id: string }) => p.id !== inherited)) expect(p.snowMapDocuments).toEqual([]);
    } finally {
      await db.delete(customerDocuments).where(inArray(customerDocuments.id, ids));
    }
  });
  it("preserves site PATCH omission, normalizes empty inputs and never marks a map received by a settings write", async () => {
    const url = `/api/snow/sites/${site}`;
    expect((await request(app()).patch(url).send({ priorityTag: "open_by_7am", mapRequestedOn: "2026-11-30", notes: "Entry" })).status).toBe(200);
    await request(app()).patch(url).send({ notes: "Updated" });
    let p = (await request(app()).get(plan())).body.properties.find((p: { id: string }) => p.id === site);
    expect(p.settings).toEqual({ priorityTag: "open_by_7am", mapRequestedOn: "2026-11-30", notes: "Updated" });
    await request(app()).patch(url).send({ priorityTag: null, mapRequestedOn: "" });
    p = (await request(app()).get(plan())).body.properties.find((p: { id: string }) => p.id === site);
    expect(p.settings).toEqual({ priorityTag: null, mapRequestedOn: null, notes: "Updated" });
    expect((await request(app()).patch(url).send({ mapRequestedOn: "2026-02-30" })).status).toBe(400);
  });
  it("enforces roles, company identity, foreign IDs, coverage, and dated seasons", async () => {
    expect((await request(app("field_manager")).get(plan())).status).toBe(200);
    expect((await request(app("field_manager")).put(needs()).send({ needs: [] })).status).toBe(403);
    expect((await request(app("field")).get(plan())).status).toBe(403);
    expect((await request(app()).get(plan()).set("X-Company-Id", foreign)).status).toBe(409);
    expect((await request(app()).put(needs(foreignProperty)).send({ needs: [] })).status).toBe(404);
    expect((await request(app()).put(needs(uncovered)).send({ needs: [] })).status).toBe(404);
    expect((await request(app()).get(plan(randomUUID()))).status).toBe(404);
    expect((await request(app("admin", foreign)).patch(`/api/snow/sites/${site}`).send({ notes: "bad" })).status).toBe(404);
  });
  it("guards copy-forward to an empty later season, maps teams by name and preserves source order", async () => {
    await request(app()).put(needs(site, earlier)).send({ needs: [{ method: "hand", teamId: oldTeam, triggerOverrideInches: 1.5, overrideReason: "Door" }] });
    await request(app()).put(needs(inherited, earlier)).send({ needs: [{ method: "hand", teamId: oldTeam }] });
    await request(app()).put(`/api/snow/teams/${oldTeam}/stops`).send({ customerIds: [inherited, site] });
    const url = `/api/snow/plan/copy-from?season=${season}&from=${earlier}`;
    expect((await request(app()).post(url).send({})).status).toBe(409);
    for (const id of [site, inherited]) await request(app()).put(needs(id)).send({ needs: [] });
    expect((await request(app()).post(url).send({})).status).toBe(200);
    const result = (await request(app()).get(plan())).body;
    expect(result.teams.find((t: { id: string }) => t.id === team).stops.map((s: { customerId: string }) => s.customerId)).toEqual([inherited, site]);
    expect(result.properties.find((p: { id: string }) => p.id === site).needs[0]).toMatchObject({ teamId: team, triggerOverrideInches: 1.5, overrideReason: "Door" });
    expect((await request(app()).post(url).send({})).status).toBe(409);
    expect((await request(app()).post(`/api/snow/plan/copy-from?season=${earlier}&from=${season}`).send({})).status).toBe(409);
  }, 30_000);
  it("serializes competing need writes and empty-target copies without duplicate route membership", async () => {
    const results = await Promise.all([1, 2].map(() => request(app()).put(needs()).send({ needs: [{ method: "hand", teamId: team }] })));
    expect(results.map(r => r.status)).toEqual([200, 200]);
    const stops = await db.select().from(snowTeamStops).where(and(eq(snowTeamStops.companyId, company), eq(snowTeamStops.teamId, team), eq(snowTeamStops.customerId, site)));
    expect(stops).toHaveLength(1);
    // A separate empty season has exactly one winning copy, even with simultaneous requests.
    const target = randomUUID();
    await db.insert(seasons).values({ id: target, companyId: company, name: "Copy race", startDate: "2027-01-01", endDate: "2027-12-31" });
    const copies = await Promise.all([1, 2].map(() => request(app()).post(`/api/snow/plan/copy-from?season=${target}&from=${earlier}`).send({})));
    expect(copies.map(r => r.status).sort()).toEqual([200, 409]);
    const copied = await db.select().from(snowPlanNeeds).where(and(eq(snowPlanNeeds.companyId, company), eq(snowPlanNeeds.seasonId, target)));
    expect(copied).toHaveLength(2);
    expect(copied.every(n => n.teamId === null)).toBe(true);
  }, 30_000);
  it("flags missing wording, missing contract depths despite an override and uncovered areas without persisting readiness", async () => {
    await db.update(agreementTerms).set({ snowTriggers: null, snowWalksInches: null }).where(eq(agreementTerms.id, parentTerm));
    expect((await request(app()).put(needs(inherited)).send({ needs: [
      { method: "hand", triggerOverrideInches: 0, overrideReason: "Safety" }, { method: "plow" },
    ] })).status).toBe(200);
    const p = (await request(app()).get(plan())).body.properties.find((p: { id: string }) => p.id === inherited);
    expect(p.issues).toEqual(expect.arrayContaining([
      { code: "triggers", reason: "missing_wording" }, { code: "triggers", reason: "missing_depth" },
      { code: "triggers", reason: "Safety" }, { code: "coverage", reason: null },
    ]));
    expect(p.needs.find((n: { method: string }) => n.method === "hand").effectiveTrigger).toBe(0);
  });
  it("deleting a team unassigns needs and cascades its route without deleting the needs", async () => {
    const before = await db.select().from(snowPlanNeeds).where(and(eq(snowPlanNeeds.companyId, company), eq(snowPlanNeeds.teamId, team)));
    expect(before.length).toBeGreaterThan(0);
    expect((await request(app()).delete(`/api/snow/teams/${team}?season=${season}`)).status).toBe(204);
    const after = await db.select().from(snowPlanNeeds).where(inArray(snowPlanNeeds.id, before.map(n => n.id)));
    expect(after).toHaveLength(before.length);
    expect(after.every(n => n.teamId === null)).toBe(true);
    expect(await db.select().from(snowTeamStops).where(eq(snowTeamStops.teamId, team))).toHaveLength(0);
  });
  it("rejects NULL-unsafe override pairs at the database boundary", async () => {
    for (const values of [
      { triggerOverrideInches: 0, overrideReason: null },
      { triggerOverrideInches: null, overrideReason: "Missing number" },
      { triggerOverrideInches: 0, overrideReason: " " },
    ]) {
      await expect(db.insert(snowPlanNeeds).values({ companyId: company, seasonId: future, customerId: site, method: "hand", ...values })).rejects.toThrow();
    }
  });
  it("preserves synthetic SN4 rows when the migration runs twice, enforcing both partial indexes", async () => {
    const ddl = readFileSync(new URL("../../../../.migration-backup/migrations/0115_snow_multiple_teams.sql", import.meta.url), "utf8");
    // Transaction-local temporary table shadows the real owner; no customer rows are touched.
    await db.transaction(async tx => {
      await tx.execute(sql.raw(`CREATE TEMP TABLE snow_plan_needs (
        id text PRIMARY KEY, season_id text, customer_id text, method text, team_id text,
        scope_note text, CONSTRAINT snow_plan_needs_season_customer_method_key UNIQUE(season_id,customer_id,method)
      ) ON COMMIT DROP`));
      await tx.execute(sql.raw(`INSERT INTO snow_plan_needs VALUES ('sn4','s','c','plow','t','retained')`));
      await tx.execute(sql.raw(ddl)); await tx.execute(sql.raw(ddl));
      expect((await tx.execute(sql.raw("SELECT * FROM snow_plan_needs"))).rows).toEqual([
        { id: "sn4", season_id: "s", customer_id: "c", method: "plow", team_id: "t", scope_note: "retained" },
      ]);
      await tx.execute(sql.raw(`INSERT INTO snow_plan_needs VALUES ('sn6','s','c','plow','u','back'), ('blank','s','c','hand',NULL,NULL)`));
      // Savepoints allow verification of both uniqueness errors without aborting the fixture.
      for (const row of ["('dup','s','c','plow','t',NULL)", "('dup','s','c','hand',NULL,NULL)"]) {
        await tx.execute(sql.raw("SAVEPOINT duplicate_check"));
        await expect(tx.execute(sql.raw(`INSERT INTO snow_plan_needs VALUES ${row}`))).rejects.toThrow();
        await tx.execute(sql.raw("ROLLBACK TO SAVEPOINT duplicate_check"));
      }
    });
  });
  it("saves multiple plow teams, retains IDs through reorder/replacement and rejects chip collisions without changes", async () => {
    const second = randomUUID(), third = randomUUID();
    await db.insert(snowTeams).values([second, third].map(id => ({
      id, companyId: company, seasonId: season, name: id, kind: "crew" as const, leaderPersonId: leader, methods: ["plow"],
    })));
    const body = { needs: [{ method: "plow", teamId: plow, scopeNote: "front" }, { method: "plow", teamId: second, scopeNote: "back" }] };
    expect((await request(app()).put(needs()).send(body)).status).toBe(200);
    const read = () => db.select().from(snowPlanNeeds).where(and(eq(snowPlanNeeds.companyId, company), eq(snowPlanNeeds.customerId, site), eq(snowPlanNeeds.seasonId, season))).orderBy(snowPlanNeeds.id);
    const saved = await read();
    const projection = (await request(app()).get(plan())).body;
    expect(projection.properties.find((p: { id: string }) => p.id === site).needs.map((n: { id: string }) => n.id).sort()).toEqual(saved.map(n => n.id).sort());
    for (const id of [plow, second]) expect(projection.teams.find((t: { id: string }) => t.id === id).stops.some((s: { customerId: string }) => s.customerId === site)).toBe(true);
    expect((await request(app()).put(needs()).send({ needs: [...body.needs].reverse() })).status).toBe(200);
    expect((await read()).map(n => [n.id, n.teamId])).toEqual(saved.map(n => [n.id, n.teamId]));
    const before = await read();
    const collision = await request(app()).patch(`/api/snow/plan/needs/${saved.find(n => n.teamId === second)!.id}/team`).send({ teamId: plow });
    expect(collision.status).toBe(409);
    expect(collision.body.message).toBe("That team already does this service here.");
    expect(await read()).toEqual(before);
    // Exact match reserves the second row first, before the leftover first row changes team.
    expect((await request(app()).put(needs()).send({ needs: [{ ...body.needs[0], teamId: third }, body.needs[1]] })).status).toBe(200);
    expect((await read()).find(n => n.teamId === third)!.id).toBe(saved.find(n => n.teamId === plow)!.id);
    expect((await request(app()).put(needs()).send({ needs: [{ method: "plow", teamId: second }] })).status).toBe(200);
    const sole = (await read())[0];
    expect((await request(app()).put(needs()).send({ needs: [{ method: "plow", teamId: third }] })).status).toBe(200);
    expect((await read())[0].id).toBe(sole.id);
    // Team deletion removes redundant rows, but keeps the sole row as unassigned.
    await request(app()).put(needs()).send(body);
    expect((await request(app()).delete(`/api/snow/teams/${second}?season=${season}`)).status).toBe(204);
    expect((await read()).map(n => n.teamId)).toEqual([plow]);
    expect((await request(app()).delete(`/api/snow/teams/${plow}?season=${season}`)).status).toBe(204);
    expect((await read()).map(n => n.teamId)).toEqual([null]);
  }, 60000);
  it("enforces the exact multi-team messages and the 30-row limit without mutating saved needs", async () => {
    const cases = [
      { needs: [{ method: "plow", teamId: "a" }, { method: "plow", teamId: "a" }], message: "A team can only be listed once for each service." },
      { needs: [{ method: "plow" }, { method: "plow", teamId: null }], message: "Pick a team or remove the empty row." },
      { needs: [{ method: "plow", teamId: "a" }, { method: "plow" }], message: "Pick a team or remove the empty row." },
      { needs: [{ method: "plow", teamId: "a" }, { method: "plow", teamId: "b", triggerOverrideInches: 1, overrideReason: "Hill" }], message: "All teams on one service share the same trigger." },
      { needs: [{ method: "plow", teamId: "a", triggerOverrideInches: 1, overrideReason: "Front" }, { method: "plow", teamId: "b", triggerOverrideInches: 1, overrideReason: "Back" }], message: "All teams on one service share the same trigger." },
    ];
    const before = await db.select().from(snowPlanNeeds).where(eq(snowPlanNeeds.companyId, company));
    for (const { needs: rows, message } of cases) {
      const parsed = snowNeedsInput.safeParse({ needs: rows });
      expect(parsed.success).toBe(false);
      if (!parsed.success) expect(parsed.error.issues.map(i => i.message)).toContain(message);
      expect((await request(app()).put(needs()).send({ needs: rows })).status).toBe(400);
    }
    expect(await db.select().from(snowPlanNeeds).where(eq(snowPlanNeeds.companyId, company))).toEqual(before);
    const thirty = Array.from({ length: 30 }, (_, i) => ({ method: "plow", teamId: String(i) }));
    expect(snowNeedsInput.safeParse({ needs: thirty }).success).toBe(true);
    expect(snowNeedsInput.safeParse({ needs: [...thirty, { method: "hand" }] }).success).toBe(false);
  });
  it("deduplicates same-name and unmapped teams on copy-forward without blank/assigned mixtures", async () => {
    const target = randomUUID(), a = randomUUID(), b = randomUUID(), unmapped = randomUUID(), dest = randomUUID();
    await db.insert(seasons).values({ id: target, companyId: company, name: "SN6 target", startDate: "2027-01-01", endDate: "2027-12-31" });
    await db.insert(snowTeams).values([
      ...[a, b].map(id => ({ id, companyId: company, seasonId: earlier, name: "Duplicate source", kind: "crew" as const, leaderPersonId: leader, methods: ["plow"] })),
      { id: unmapped, companyId: company, seasonId: earlier, name: "Unmapped", kind: "crew", leaderPersonId: leader, methods: ["plow", "hand"] },
      { id: dest, companyId: company, seasonId: target, name: "Duplicate source", kind: "crew", leaderPersonId: leader, methods: ["plow"] },
    ]);
    await request(app()).put(needs(site, earlier)).send({ needs: [
      { method: "plow", teamId: a }, { method: "plow", teamId: b }, { method: "plow", teamId: unmapped },
      { method: "hand", teamId: oldTeam }, { method: "hand", teamId: unmapped },
    ] });
    expect((await request(app()).post(`/api/snow/plan/copy-from?season=${target}&from=${earlier}`)).status).toBe(200);
    const copied = await db.select().from(snowPlanNeeds).where(and(eq(snowPlanNeeds.seasonId, target), eq(snowPlanNeeds.customerId, site)));
    expect(copied.map(n => [n.method, n.teamId]).sort()).toEqual([["hand", null], ["plow", dest]]);
  }, 60000);
});
