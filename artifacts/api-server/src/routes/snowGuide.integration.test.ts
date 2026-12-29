// @vitest-environment node
import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { agreements, agreementTerms, companies, companyUsers, customers, invoices, seasons, snowBillingLines,
  snowGuides, snowGuideStandards, snowHistoryInvoices, snowHistoryLines, snowHistoryStorms, termRates, users,
  pool as schemaPool } from "@workspace/db";
import { db, pool } from "../db";
import { registerSnowRoutes } from "./snow";
import { readSnowGuide } from "../services/snowGuides";

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });

const company = randomUUID(), other = randomUUID(), actor = randomUUID();
const season = randomUUID(), lastSeason = randomUUID(), otherSeason = randomUUID();
const aspen = randomUUID(), flat = randomUUID(), bare = randomUUID(), none = randomUUID(), foreign = randomUUID();

function app(role = "admin", companyId = company, tags: string[] = []) {
  const instance = express();
  instance.use(express.json(), (req, _res, next) => {
    Object.assign(req, { isAuthenticated: () => true, user: { id: actor, activeCompanyId: companyId, activeRole: role, activeTags: tags } });
    next();
  });
  registerSnowRoutes(instance);
  return instance;
}
const list = async (seasonId = season) => (await request(app()).get(`/api/snow/guide?season=${seasonId}`)).body;
const row = async (customerId: string) => (await list()).properties.find((p: { customerId: string }) => p.customerId === customerId);
const detail = async (customerId: string, seasonId = season) =>
  (await request(app()).get(`/api/snow/guide/${customerId}?season=${seasonId}`)).body;
const put = (customerId: string, body: object, seasonId = season, role = "admin", companyId = company) =>
  request(app(role, companyId)).put(`/api/snow/guide/${customerId}?season=${seasonId}`).send(body);
const value = (measure: string, quantity: number, band = "2_4", level = "full") => ({ level, band, measure, quantity });
const standards = [value("hand", 44), value("ice_melt_lbs", 750)];

let sequence = 0;
/** One confirmed QuickBooks storm for a property, the shape SG1 imports. */
async function pastStorm(qboCustomerId: string, snowfallIn: number, work: [string, number][]) {
  const n = ++sequence;
  const startDate = new Date(Date.UTC(2023, 10, n)).toISOString().slice(0, 10);
  const [storm] = await db.insert(snowHistoryStorms).values({ companyId: company, startDate, endDate: startDate,
    snowfallIn, snowfallLowIn: snowfallIn, snowfallHighIn: snowfallIn, observerCount: 3 }).returning();
  const [invoice] = await db.insert(snowHistoryInvoices).values({ companyId: company, qboInvoiceId: `sg2-${n}`, docNumber: `SG2-${n}`,
    invoiceDate: startDate, qboCustomerId, qboCustomerName: qboCustomerId, stormId: storm.id, matchStatus: "confirmed" }).returning();
  await db.insert(snowHistoryLines).values(work.map(([measure, quantity], sortOrder) => ({ companyId: company,
    historyInvoiceId: invoice.id, qboLineId: String(sortOrder), itemName: measure, description: "", measure: measure as "hand",
    kind: "work" as const, quantity: String(quantity), amountCents: 100, sortOrder })));
}

async function contract(customerId: string, snowPricing: "time_and_materials" | "flat_rate", start = "2026-10-01") {
  const [agreement] = await db.insert(agreements).values({ companyId: company, customerId }).returning();
  const [term] = await db.insert(agreementTerms).values({ companyId: company, agreementId: agreement.id, seasonLabel: "2026-27 Snow",
    line: "snow", billingType: snowPricing === "flat_rate" ? "equal_monthly" : snowPricing, snowPricing, status: "active",
    startDate: start, endDate: "2027-05-31" }).returning();
  await db.insert(termRates).values(([["rate_hand_shovel", "HR", 7500], ["rate_ice_melt", "lb", 100]] as const)
    .map(([rateKey, unit, priceCents], sortOrder) => ({ companyId: company, termId: term.id, rateKey, unit,
      line: "snow" as const, category: "Snow", label: rateKey, priceCents, sortOrder })));
  return term.id;
}
let aspenTerm = "";
const property = (id: string, name: string, extra: object = {}) =>
  ({ id, companyId: company, name, street: "1 Synthetic", city: "Test", state: "CO", zip: "80000", ...extra });

describe("SG2 storm guide", () => {
  beforeAll(async () => {
    await db.insert(companies).values([{ id: company, name: "Synthetic SG2", slug: company }, { id: other, name: "Other SG2", slug: other }]);
    await db.insert(users).values({ id: actor, name: "SG2 Admin", passwordHash: "not-a-login" });
    await db.insert(companyUsers).values({ companyId: company, userId: actor, role: "admin" });
    await db.insert(seasons).values([
      { id: season, companyId: company, name: "2026-27", startDate: "2026-10-01", endDate: "2027-05-31" },
      { id: lastSeason, companyId: company, name: "2025-26", startDate: "2025-10-01", endDate: "2026-05-31" },
      { id: otherSeason, companyId: other, name: "Other", startDate: "2026-10-01", endDate: "2027-05-31" },
    ]);
    await db.insert(customers).values([
      property(aspen, "Aspen", { qboCustomerId: "sg2-aspen" }), property(flat, "Flat", { qboCustomerId: "sg2-flat" }),
      property(bare, "Bare"), property(none, "Nocontract"), { ...property(foreign, "Foreign"), companyId: other },
    ]);
    aspenTerm = await contract(aspen, "time_and_materials");
    await contract(flat, "flat_rate");
    await contract(bare, "time_and_materials", "2027-01-15"); // starts mid-season
    await pastStorm("sg2-aspen", 3, [["hand", 40], ["ice_melt_lbs", 740]]);
    await pastStorm("sg2-aspen", 3, [["hand", 44], ["plow", 4], ["ice_melt_lbs", 760]]);
    await pastStorm("sg2-aspen", 3, [["hand", 52]]);
    await pastStorm("sg2-aspen", 5, [["hand", 60]]);
    await pastStorm("sg2-aspen", 5, [["hand", 60]]);
    await pastStorm("sg2-aspen", 1, [["hand", 2]]);
  });
  afterAll(async () => {
    await db.delete(invoices).where(eq(invoices.companyId, company));
    await db.delete(companies).where(inArray(companies.id, [company, other]));
    await db.delete(users).where(eq(users.id, actor));
    await Promise.all([pool.end(), schemaPool.end()]);
  });

  it("lists contract-covered properties without creating guides", async () => {
    const body = await list();
    expect(body.properties.map((p: { name: string }) => p.name)).toEqual(["Aspen", "Bare", "Flat"]);
    expect(body).toMatchObject({ tolerancePct: 20 });
    expect(body.properties[0]).toMatchObject({ storms: 6, status: "not_set", enoughHistory: true, billingBasis: "time_and_materials" });
    expect(body.properties[1]).toMatchObject({ storms: 0, status: "not_set", enoughHistory: false });
    const page = await detail(aspen);
    expect(page).toMatchObject({ guide: null, previous: null, billingBasis: "time_and_materials", contract: { termId: aspenTerm } });
    expect(page.storms).toHaveLength(6);
    expect((await detail(flat))).toMatchObject({ billingBasis: "flat_rate", rates: null });
    expect((await detail(none))).toMatchObject({ billingBasis: "no_contract", rates: null, contract: null });
    expect(await db.select().from(snowGuides).where(eq(snowGuides.companyId, company))).toHaveLength(0);
  });

  it("saves a draft, decides each standard's source, and prices it", async () => {
    const res = await put(aspen, { standards: [...standards, value("atv", 3)] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.guide.approvedAt).toBeNull();
    const byMeasure = Object.fromEntries(res.body.guide.standards.map((s: { measure: string }) => [s.measure, s]));
    expect(byMeasure.hand).toMatchObject({ source: "history", stormsUsed: 3 });
    expect(byMeasure.ice_melt_lbs).toMatchObject({ source: "history", stormsUsed: 3 });
    expect(byMeasure.atv).toMatchObject({ source: "manual", stormsUsed: null });
    // ATV has no rate on this contract.
    expect((await row(aspen))).toMatchObject({ status: "draft", fullPrices: { "2_4": { cents: null, missingRate: true } } });
    expect((await put(aspen, { standards: [value("hand", 0)], approve: true })).status).toBe(422);
    expect((await put(flat, { standards, approve: true })).status).toBe(200);
    expect((await row(flat)).fullPrices["2_4"]).toEqual({ cents: null, missingRate: false });
  });

  it("holds an approved guide through new storms and rate changes", async () => {
    const approved = (await put(aspen, { standards, approve: true })).body.guide;
    expect(approved).toMatchObject({ approvedByName: "SG2 Admin" });
    expect((await row(aspen))).toMatchObject({ status: "approved", changeSuggested: false, fullPrices: { "2_4": { cents: 44 * 7500 + 750 * 100 } } });
    for (let i = 0; i < 4; i++) await pastStorm("sg2-aspen", 3, [["hand", 80], ["ice_melt_lbs", 900]]);
    await db.update(termRates).set({ priceCents: 8000 }).where(and(eq(termRates.termId, aspenTerm), eq(termRates.rateKey, "rate_hand_shovel")));
    expect((await detail(aspen)).guide).toEqual(approved);
    expect((await row(aspen))).toMatchObject({ status: "approved", changeSuggested: true, fullPrices: { "2_4": { cents: 44 * 8000 + 750 * 100 } } });
  });

  it("keeps an approval on an untouched save and clears it on an edit", async () => {
    const before = (await detail(aspen)).guide;
    expect((await put(aspen, { standards })).body.guide).toEqual(before);
    expect((await put(aspen, { standards, approve: true })).body.guide).toEqual(before);
    const edited = (await put(aspen, { standards: [value("hand", 45), value("ice_melt_lbs", 750)] })).body.guide;
    expect(edited).toMatchObject({ approvedAt: null, approvedByName: null });
    expect((await row(aspen)).status).toBe("draft");
    expect((await put(aspen, { standards, approve: true })).body.guide.approvedAt).not.toBeNull();
    // Changing only the cutoff is an edit too; leaving it out keeps the saved one.
    const cut = (await put(aspen, { standards, lightMaxHandHours: 10 })).body.guide;
    expect(cut).toMatchObject({ lightMaxHandHours: 10, approvedAt: null });
    expect((await put(aspen, { standards })).body.guide.lightMaxHandHours).toBe(10);
  });

  it("offers last season's approved values without altering them in a new season", async () => {
    const old = [value("hand", 30), value("plow", 2)];
    expect((await put(aspen, { standards: old, lightMaxHandHours: 12, approve: true }, lastSeason)).status).toBe(200);
    await db.delete(snowGuides).where(and(eq(snowGuides.companyId, company), eq(snowGuides.seasonId, season)));
    const snapshot = await db.select().from(snowGuides).where(eq(snowGuides.seasonId, lastSeason));
    const page = await detail(aspen);
    expect(page.guide).toBeNull();
    expect(page.previous).toMatchObject({ season: { id: lastSeason }, lightMaxHandHours: 12 });
    const kept = (await put(aspen, { standards: old, approve: true })).body.guide;
    expect(kept.standards.map((s: { source: string }) => s.source)).toEqual(["manual", "manual"]);
    await put(aspen, { standards: [value("hand", 99)] });
    expect(await db.select().from(snowGuides).where(eq(snowGuides.seasonId, lastSeason))).toEqual(snapshot);
    const [guide] = snapshot;
    expect((await db.select().from(snowGuideStandards).where(eq(snowGuideStandards.guideId, guide.id))).map(s => s.quantity).sort()).toEqual([2, 30]);
  });

  it("takes the pricing date as a parameter and never writes billing", async () => {
    expect((await readSnowGuide(company, season, aspen, "2026-12-25")).asOf).toBe("2026-12-25");
    expect((await readSnowGuide(company, season, bare, "2026-11-01")).billingBasis).toBe("no_contract");
    expect(await db.select().from(snowBillingLines).where(eq(snowBillingLines.companyId, company))).toHaveLength(0);
    expect(await db.select().from(invoices).where(eq(invoices.companyId, company))).toHaveLength(0);
  });

  it("allows admin and office only, inside their own company", async () => {
    for (const [role, tags, status] of [["admin", [], 200], ["account_manager", [], 200], ["office", [], 200],
      ["field_manager", [], 403], ["field_manager", ["billing"], 403], ["crew_supervisor", [], 403]] as const) {
      const agent = app(role, company, [...tags]);
      expect((await request(agent).get(`/api/snow/guide?season=${season}`)).status, `${role} ${tags}`).toBe(status);
      expect((await request(agent).get(`/api/snow/guide/${aspen}?season=${season}`)).status).toBe(status);
      if (status === 403) expect((await request(agent).put(`/api/snow/guide/${aspen}?season=${season}`).send({ standards })).status).toBe(403);
    }
    expect((await request(app()).get("/api/snow/guide")).status).toBe(400);
    expect((await request(app()).get(`/api/snow/guide?season=${otherSeason}`)).status).toBe(404);
    expect((await put(aspen, { standards }, otherSeason)).status).toBe(404);
    expect((await put(foreign, { standards })).status).toBe(404);
    expect((await request(app()).get(`/api/snow/guide/${foreign}?season=${season}`)).status).toBe(404);
    expect((await put(aspen, { standards }, season, "admin", other)).status).toBe(404);
    expect((await request(app()).get(`/api/snow/guide?season=${season}`).set("X-Company-Id", other)).status).toBe(409);
  });

  it("lets only an admin change the tolerance, between 5 and 50", async () => {
    const patch = (body: object, role = "admin") => request(app(role)).patch("/api/snow/billing-settings").send(body);
    expect((await patch({ guideTolerancePct: 30 }, "office")).status).toBe(403);
    for (const guideTolerancePct of [4, 51, 10.5, ""]) expect((await patch({ guideTolerancePct })).status).toBe(400);
    expect((await patch({ guideTolerancePct: 30 })).body.guideTolerancePct).toBe(30);
    // Another setting saved later leaves it alone.
    expect((await patch({ accumulationCheckCents: 8000 })).body.guideTolerancePct).toBe(30);
    expect((await list()).tolerancePct).toBe(30);
  });

  it("lists with the same number of queries however many properties there are", async () => {
    const count = async () => {
      const spy = vi.spyOn(pool, "query");
      const body = await list();
      const calls = spy.mock.calls.length;
      spy.mockRestore();
      return { calls, properties: body.properties.length };
    };
    const small = await count();
    for (let i = 0; i < 8; i++) {
      const id = randomUUID();
      await db.insert(customers).values(property(id, `Extra ${i}`, { qboCustomerId: `sg2-extra-${i}` }));
      await contract(id, "time_and_materials");
      await pastStorm(`sg2-extra-${i}`, 3, [["hand", 5]]);
      expect((await put(id, { standards, approve: true })).status).toBe(200);
    }
    const large = await count();
    expect(large.properties).toBe(small.properties + 8);
    expect(large.calls).toBeGreaterThan(5);
    expect(large.calls).toBe(small.calls);
  });
});
